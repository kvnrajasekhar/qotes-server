require('dotenv').config({ quiet: true });
const { writeFileSync } = require('node:fs');
const { resolveTxt } = require('node:dns').promises;
const mongoose = require('mongoose');
const Redis = require('ioredis');
const evidence = { checkedAt: new Date().toISOString(), checks: {} };
async function check(name, fn) {
  try {
    evidence.checks[name] = await fn();
  } catch (error) {
    evidence.checks[name] = { passed: false, error: error.code || error.name };
  }
}
(async () => {
  await check('mongodb', async () => {
    if (!process.env.MONGO_URI) return { configured: false };
    const connection = await mongoose
      .createConnection(process.env.MONGO_URI, {
        serverSelectionTimeoutMS: 10000,
        autoIndex: false,
      })
      .asPromise();
    try {
      const hello = await connection.db.admin().command({ hello: 1 });
      const ping = await connection.db.admin().command({ ping: 1 });
      return {
        passed: ping.ok === 1,
        replicaSet: Boolean(hello.setName),
        transactionCapableTopology: Boolean(hello.setName || hello.msg === 'isdbgrid'),
        restoreDrill: 'not performed',
      };
    } finally {
      await connection.close();
    }
  });
  await check('redis', async () => {
    if (!process.env.REDIS_URL) return { configured: false };
    const url = process.env.REDIS_URL.replace(/^redis:\/\//, 'rediss://');
    const redis = new Redis(url, {
      lazyConnect: true,
      tls: { rejectUnauthorized: true },
      connectTimeout: 10000,
      retryStrategy: () => null,
      maxRetriesPerRequest: 0,
    });
    redis.on('error', () => {});
    try {
      await redis.connect();
      return {
        passed: (await redis.ping()) === 'PONG',
        certificateVerified: true,
        restoreDrill: 'not performed',
      };
    } finally {
      redis.disconnect();
    }
  });
  await check('mailSender', async () => {
    if (!process.env.BREVO_API_KEY) return { configured: false, delivery: 'not tested' };
    const response = await fetch('https://api.brevo.com/v3/smtp/senders', {
      headers: { 'api-key': process.env.BREVO_API_KEY },
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return { passed: false, status: response.status };
    const data = await response.json();
    const sender = data.senders?.find(row => row.email === process.env.EMAIL);
    return {
      configured: true,
      senderActive: Boolean(sender?.active),
      delivery: 'not tested; requires test inbox',
    };
  });
  const domain = process.env.EMAIL?.split('@')[1];
  if (domain) {
    await check('senderDns', async () => {
      const spf = (await resolveTxt(domain))
        .map(row => row.join(''))
        .filter(row => row.startsWith('v=spf1'));
      const dmarc = (await resolveTxt('_dmarc.' + domain))
        .map(row => row.join(''))
        .filter(row => row.startsWith('v=DMARC1'));
      return {
        spfPresent: spf.length === 1,
        dmarcPresent: dmarc.length === 1,
        controlledDomain: domain !== 'gmail.com',
        dkim: 'not checked; selector required',
        note: 'DNS presence does not prove alignment or inbox delivery.',
      };
    });
  }
  writeFileSync('docs/operations/dependency-probe.json', JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify(evidence, null, 2));
})().catch(() => {
  console.error('Dependency probe failed');
  process.exitCode = 1;
});
