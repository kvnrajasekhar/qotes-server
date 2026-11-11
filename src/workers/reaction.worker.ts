import dotenv from 'dotenv';
import mongoose from 'mongoose';
import logger from '../shared/utils/logger.util';
import { connectToDatabase } from '../config/database';
import { kafka, producer } from '../infrastructure/kafka/config/kafka.config';
import Reaction, { REACTION_TYPES, ReactionType } from '../models/reaction.model';
import Quote from '../models/quote.model';

dotenv.config();

const DLQ_TOPIC = 'reaction-events-dlq';
const consumer = kafka.consumer({ groupId: 'reaction-persistence-group' });

interface MessageMeta {
  topic: string;
  partition: number;
  offset: string;
  key: string | null;
  replayedAt: string | null;
  traceId: string | null;
  userId: string | null;
  quoteId: string | null;
  action: string | null;
}

interface ReactionPayload {
  userId: string;
  quoteId: string;
  type: ReactionType;
  action: string;
  oldType?: ReactionType;
}

const isReactionType = (value: unknown): value is ReactionType =>
  typeof value === 'string' && REACTION_TYPES.some(reactionType => reactionType === value);

const buildMessageMeta = (
  topic: string,
  partition: number,
  message: any,
  payload: ReactionPayload
): MessageMeta => ({
  topic,
  partition,
  offset: message.offset,
  key: message.key?.toString() || null,
  replayedAt: message.headers?.replayedAt?.toString() || null,
  traceId: message.headers?.traceId?.toString() || null,
  userId: payload?.userId || null,
  quoteId: payload?.quoteId || null,
  action: payload?.action || null,
});

const runReactionWorker = async (): Promise<void> => {
  await connectToDatabase();
  await consumer.connect();
  await producer.connect();
  await consumer.subscribe({ topic: 'reaction-events', fromBeginning: false });

  logger.info('Reaction consumer worker started', {
    service: 'reaction-worker',
    groupId: 'reaction-persistence-group',
    topic: 'reaction-events',
  });

  await consumer.run({
    eachMessage: async ({ topic, partition, message }) => {
      const payload: ReactionPayload = JSON.parse(message.value?.toString() || '{}');
      const meta = buildMessageMeta(topic, partition, message, payload);

      logger.info('Kafka reaction event received', meta);

      if (meta.replayedAt) {
        logger.debug('Processing replayed Kafka message', meta);
      }

      try {
        if (
          !isReactionType(payload.type) ||
          (payload.action === 'updated' && !isReactionType(payload.oldType))
        ) {
          throw new Error('Reaction event contains an unsupported reaction type');
        }

        const userObjId = new mongoose.Types.ObjectId(payload.userId);
        const quoteObjId = new mongoose.Types.ObjectId(payload.quoteId);

        if (payload.action === 'added') {
          const existing = await Reaction.findOneAndUpdate(
            { user: userObjId, quote: quoteObjId },
            { type: payload.type },
            { upsert: true, new: false }
          );

          if (!existing) {
            const update: any = { [`reactions.${payload.type}`]: 1 };

            await Quote.findByIdAndUpdate(quoteObjId, { $inc: update });
            logger.info('Processed reaction added event', {
              ...meta,
              result: 'added',
              type: payload.type,
            });
          }
        } else if (payload.action === 'updated') {
          const update: any = {
            [`reactions.${payload.oldType}`]: -1,
            [`reactions.${payload.type}`]: 1,
          };

          await Promise.all([
            Reaction.updateOne({ user: userObjId, quote: quoteObjId }, { type: payload.type }),
            Quote.findByIdAndUpdate(quoteObjId, { $inc: update }),
          ]);

          logger.info('Processed reaction updated event', {
            ...meta,
            result: 'updated',
            oldType: payload.oldType,
            type: payload.type,
          });
        } else if (payload.action === 'removed') {
          const deleted = await Reaction.findOneAndDelete({
            user: userObjId,
            quote: quoteObjId,
          });

          if (deleted) {
            const update: any = { [`reactions.${payload.type}`]: -1 };

            await Quote.findByIdAndUpdate(quoteObjId, { $inc: update });
            logger.info('Processed reaction removed event', {
              ...meta,
              result: 'removed',
            });
          }
        } else {
          logger.warn('Received unsupported reaction action', meta);
        }
      } catch (err: any) {
        logger.error('Kafka reaction processing failed, sending to DLQ', {
          ...meta,
          error: err,
        });

        await producer.send({
          topic: DLQ_TOPIC,
          messages: [
            {
              key: message.key?.toString() || null,
              value: message.value,
              headers: {
                error: err.message,
                stack: err.stack || '',
                timestamp: Date.now().toString(),
                isRetry: 'true',
              },
            },
          ],
        });
      }
    },
  });
};

runReactionWorker().catch((err: Error) => {
  logger.error('Reaction worker failed to start', { error: err });
  process.exit(1);
});
