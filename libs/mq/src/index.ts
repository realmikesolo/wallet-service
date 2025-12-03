import type { Logger } from 'logger';
import { Connection } from 'rabbitmq-client';
import { type CommandRoutingKey, CommandRoutingKeySchema, type EventRoutingKey } from 'schemas';

export function connectMq(logger: Logger, amqpUrl: string) {
  const client = new Connection(amqpUrl);

  client.on('error', (err) => {
    logger.error(err, 'RabbitMQ connection error');
  });

  client.on('connection', () => {
    logger.info('RabbitMQ connection established');
  });

  return client;
}

export type MQ = ReturnType<typeof connectMq>;

export function createCommandPublisher(mq: MQ) {
  const internalPublisher = mq.createPublisher({
    confirm: true,
    exchanges: [
      {
        exchange: 'wallet.commands',
        type: 'direct',
        durable: true,
      },
    ],
  });

  return {
    async sendCommand(routingKey: CommandRoutingKey, body: unknown) {
      await internalPublisher.send(
        {
          exchange: 'wallet.commands',
          routingKey,
        },
        body,
      );
    },
  };
}

export function createCommandsConsumer(
  logger: Logger,
  mq: MQ,
  options: {
    queue: string;
    routingKeys: CommandRoutingKey[];
    handler: (msg: { body: unknown; routingKey: CommandRoutingKey }) => Promise<void> | void;
  },
) {
  const consumer = mq.createConsumer(
    {
      queue: options.queue,
      queueOptions: {
        durable: true,
        autoDelete: false,
        arguments: {
          'x-dead-letter-exchange': 'wallet.commands.dlq',
          'x-dead-letter-routing-key': `${options.queue}.dlq`,
        },
      },
      exchanges: [
        {
          exchange: 'wallet.commands',
          type: 'direct',
          durable: true,
        },
        {
          exchange: 'wallet.commands.dlq',
          type: 'direct',
          durable: true,
        },
      ],
      queueBindings: options.routingKeys.map((routingKey) => ({
        exchange: 'wallet.commands',
        routingKey,
      })),
    },
    async (msg) => {
      const routingKeyResult = CommandRoutingKeySchema.safeParse(msg.routingKey);
      if (!routingKeyResult.success) {
        logger.error({ routingKey: msg.routingKey }, 'Invalid routing key received in commands consumer');
        return 2;
      }

      try {
        await options.handler({
          body: msg.body,
          routingKey: routingKeyResult.data,
        });

        return 0;
      } catch (error) {
        logger.error({ routingKey: msg.routingKey, error, redelivered: msg.redelivered }, 'Error handling command');

        if (!msg.redelivered) {
          return 1;
        }

        return 2;
      }
    },
  );

  return consumer;
}

export function createDlqCommandConsumer(
  mq: MQ,
  options: {
    queue: string;
    handler: (msg: { body: unknown; routingKey: string }) => Promise<void> | void;
  },
) {
  const consumer = mq.createConsumer(
    {
      queue: options.queue,
      queueOptions: {
        durable: true,
        autoDelete: false,
      },
      exchanges: [
        {
          exchange: 'wallet.commands.dlq',
          type: 'direct',
          durable: true,
        },
      ],
      queueBindings: [
        {
          exchange: 'wallet.commands.dlq',
          routingKey: options.queue,
        },
      ],
    },
    async (msg) => {
      await options.handler({
        body: msg.body,
        routingKey: msg.routingKey,
      });

      return 0;
    },
  );

  return consumer;
}

export function createEventPublisher(mq: MQ) {
  const internalPublisher = mq.createPublisher({
    confirm: true,
    exchanges: [
      {
        exchange: 'wallet.events',
        type: 'topic',
        durable: true,
      },
    ],
  });

  return {
    async publishEvent(routingKey: EventRoutingKey, body: unknown) {
      await internalPublisher.send(
        {
          exchange: 'wallet.events',
          routingKey,
        },
        body,
      );
    },
  };
}

export function createEventConsumer(
  logger: Logger,
  mq: MQ,
  options: {
    queue: string;
    routingKeys: EventRoutingKey[];
    handler: (msg: { body: unknown; routingKey: EventRoutingKey }) => Promise<void> | void;
  },
) {
  const consumer = mq.createConsumer(
    {
      queue: options.queue,
      queueOptions: {
        durable: true,
        autoDelete: false,
        arguments: {
          'x-dead-letter-exchange': 'wallet.events.dlq',
          'x-dead-letter-routing-key': `${options.queue}.dlq`,
        },
      },
      exchanges: [
        {
          exchange: 'wallet.events',
          type: 'topic',
          durable: true,
        },
        {
          exchange: 'wallet.events.dlq',
          type: 'direct',
          durable: true,
        },
      ],
      queueBindings: options.routingKeys.map((routingKey) => ({
        exchange: 'wallet.events',
        routingKey,
      })),
    },
    async (msg) => {
      try {
        await options.handler({
          body: msg.body,
          routingKey: msg.routingKey as EventRoutingKey,
        });

        return 0;
      } catch (error) {
        logger.error({ routingKey: msg.routingKey, error, redelivered: msg.redelivered }, 'Error handling event');

        if (!msg.redelivered) {
          return 1;
        }

        return 2;
      }
    },
  );

  return consumer;
}

export function createDlqEventConsumer(
  mq: MQ,
  options: {
    queue: string;
    handler: (msg: { body: unknown; routingKey: string }) => Promise<void> | void;
  },
) {
  const consumer = mq.createConsumer(
    {
      queue: options.queue,
      queueOptions: {
        durable: true,
        autoDelete: false,
      },
      exchanges: [
        {
          exchange: 'wallet.events.dlq',
          type: 'direct',
          durable: true,
        },
      ],
      queueBindings: [
        {
          exchange: 'wallet.events.dlq',
          routingKey: options.queue,
        },
      ],
    },
    async (msg) => {
      await options.handler({
        body: msg.body,
        routingKey: msg.routingKey,
      });

      return 0;
    },
  );

  return consumer;
}
