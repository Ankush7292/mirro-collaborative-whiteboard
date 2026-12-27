import type { AiJobType } from '@mirro/shared';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

export const AI_QUEUE_NAME = 'mirro-ai-jobs';

export interface AiQueueJobData {
  jobId: string;
  boardId: string;
  userId: string;
  type: AiJobType;
}

export interface AiQueuePublisher {
  enqueue(data: AiQueueJobData): Promise<void>;
  close(): Promise<void>;
}

export function createBullMqAiQueue(redisUrl: string): AiQueuePublisher {
  let connection: Redis | null = null;
  let queue: Queue<AiQueueJobData> | null = null;

  const ensureQueue = () => {
    if (!queue) {
      connection = new Redis(redisUrl, {
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
      });
      queue = new Queue<AiQueueJobData>(AI_QUEUE_NAME, {
        connection,
        defaultJobOptions: {
          attempts: 2,
          backoff: { type: 'exponential', delay: 1000 },
          removeOnComplete: 200,
          removeOnFail: 200,
        },
      });
    }
    return queue;
  };

  return {
    async enqueue(data) {
      const q = ensureQueue();
      await q.add(data.type, data, { jobId: data.jobId });
    },
    async close() {
      if (queue) {
        await queue.close();
        queue = null;
      }
      if (connection) {
        connection.disconnect();
        connection = null;
      }
    },
  };
}
