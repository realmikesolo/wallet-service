import z from 'zod';

const EnvSchema = z.object({
  DATABASE_URL: z.string().nonempty(),
  SERVER_HOST: z.string().nonempty(),
  SERVER_PORT: z.string().nonempty().transform(Number),
  AMQP_URL: z.string().nonempty(),
});

export const Env = EnvSchema.parse(process.env);
