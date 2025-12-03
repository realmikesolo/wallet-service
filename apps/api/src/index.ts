import { connectDb, type Db } from 'db';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { logger } from 'logger';
import { connectMq, createCommandPublisher } from 'mq';
import { Env } from './env.js';

export const server = Fastify({ loggerInstance: logger }).withTypeProvider<ZodTypeProvider>();

const db = connectDb(Env.DATABASE_URL);

const mq = connectMq(logger, Env.AMQP_URL);
const commandPublisher = createCommandPublisher(mq);

server.setValidatorCompiler(validatorCompiler);
server.setSerializerCompiler(serializerCompiler);

// await server.register(import('@fastify/swagger'), {
//   openapi: {
//     openapi: '3.0.0',
//     info: {
//       title: 'Wallet Service API',
//       version: '1.0.0',
//     },
//     servers: [
//       {
//         url: `http://${Env.SERVER_HOST}:${Env.SERVER_PORT}`,
//       },
//     ],
//   },
// });

// await server.register(import('@fastify/swagger-ui'), {
//   routePrefix: '/docs',
//   uiConfig: {
//     docExpansion: 'full',
//     deepLinking: false,
//   },
//   uiHooks: {
//     onRequest: (request, reply, next) => {
//       next();
//     },
//     preHandler: (request, reply, next) => {
//       next();
//     },
//   },
//   staticCSP: true,
//   transformStaticCSP: (header) => header,
//   transformSpecification: (swaggerObject, request, reply) => {
//     return swaggerObject;
//   },
//   transformSpecificationClone: true,
//   logo: false as any,
// });

await Promise.all([
  import('./routes/wallet-deposit.js'),
  import('./routes/wallet-withdraw.js'),
  import('./routes/wallet-transfer.js'),
  import('./routes/wallet-history.js'),
  import('./routes/wallet-get.js'),
]).then((modules) => {
  const globals: Globals = { server, db, commandPublisher };

  for (const mod of modules) {
    mod.default(globals);
  }
});

await server.ready();
// server.swagger();

await server.listen({ host: Env.SERVER_HOST, port: Env.SERVER_PORT });

server.log.info(`Server has started`);

export type Globals = {
  server: typeof server;
  db: Db;
  commandPublisher: typeof commandPublisher;
};
