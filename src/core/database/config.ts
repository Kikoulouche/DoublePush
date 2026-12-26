import { z } from 'zod';

/** Neither an option, nor an address in disguise: PostgreSQL would read "a=b" or "x://" as one. */
const name = (maximum: number) =>
  z
    .string()
    .min(1)
    .max(maximum)
    .refine((text) => !/^[-\s]|[\p{Cc}=]|:\/\/|\s$/u.test(text));

export const databaseSchema = z.strictObject({
  engine: z.enum(['mysql', 'postgresql']),
  place: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('local'),
      host: name(255),
      port: z.int().min(1).max(65535),
    }),
    z.strictObject({
      kind: z.literal('container'),
      runtime: z.enum(['docker', 'podman']),
      name: z.string().regex(/^[A-Za-z0-9][\w.-]{0,127}$/),
    }),
  ]),
  database: name(64),
  user: name(128),
  password: z.discriminatedUnion('from', [
    /** Kept by the keyring of the system. */
    z.strictObject({ from: z.literal('stored') }),
    /** Read again each time in a .env file of the project, as the user agreed. */
    z.strictObject({ from: z.literal('env'), file: z.string().min(1).max(500), key: name(200) }),
    z.strictObject({ from: z.literal('none') }),
  ]),
  /** Empty: all of them. */
  tables: z.array(name(130)).max(500),
  content: z.enum(['everything', 'structure']),
  limitMb: z.int().min(1).max(2000),
});

export type DatabaseConfig = z.infer<typeof databaseSchema>;
