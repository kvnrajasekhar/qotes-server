import { afterEach, describe, expect, it, jest } from '@jest/globals';
jest.mock('kafkajs', () => ({ Kafka: jest.fn(() => ({ producer: () => ({ connect: jest.fn(), disconnect: jest.fn() }) })) }));
jest.mock('../../../shared/utils/logger.util', () => ({ __esModule: true, default: { info: jest.fn(), error: jest.fn() } }));
jest.mock('dotenv', () => ({ __esModule: true, default: { config: jest.fn() } }));
const original = { ...process.env };
afterEach(() => { process.env = { ...original }; });
function load() {
  let result: typeof import('./kafka.config');
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    result = require('./kafka.config');
  });
  return result!;
}
describe('optional Kafka bootstrap', () => {
  it('starts without brokers, credentials or a CA when disabled, and refuses an explicit connection', async () => {
    delete process.env.KAFKA_BROKERS; delete process.env.KAFKA_USERNAME; delete process.env.KAFKA_PASSWORD;
    process.env.ENABLE_KAFKA = 'false';
    const config = load();
    expect(config.isKafkaConnected()).toBe(false);
    await expect(config.connectKafka()).rejects.toThrow('Kafka is disabled');
  });
  it('retains configuration validation when enabled', () => {
    process.env.ENABLE_KAFKA = 'true'; delete process.env.KAFKA_BROKERS;
    expect(load).toThrow('KAFKA_BROKERS');
    process.env.KAFKA_BROKERS = 'fixture.invalid:9092'; delete process.env.KAFKA_PASSWORD;
    expect(load).toThrow('KAFKA_USERNAME and KAFKA_PASSWORD');
  });
});
