import z from 'zod';

const EnvSchema = z.object({
  DATABASE_URL: z.string().nonempty(),
  AMQP_URL: z.string().nonempty(),
});

export const Env = EnvSchema.parse(process.env);
