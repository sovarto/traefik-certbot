import * as yaml from 'js-yaml';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import logger from './logger';
import { computeGlobalHash } from './utils';

const optionsSchema = z.array(z.object({
    key: z.string(),
    value: z.union([ z.boolean(), z.string() ])
})).optional()

const configSchema = z.object({
    global: z.object({
        email: z.string().email().optional(),
        server: z.string().url().optional(),
        eab_kid: z.string().optional(),
        eab_hmac_key: z.string().optional(),
        options: optionsSchema
    }),
    groups: z.record(z.object({
        authenticator: z.string(),
        isAuthenticator3rdParty: z.boolean().optional(),
        domains: z.array(z.string()),
        options: optionsSchema,
        env: z.record(z.string()).optional(),
        files: z.record(z.string()).optional(),
    })),
});

export type Config = z.infer<typeof configSchema>;

export function loadConfig(configPath: string): Config {
    try {
        const absolutePath = path.resolve(configPath);
        const fileContents = fs.readFileSync(absolutePath, 'utf8');
        const data = yaml.load(fileContents);
        const config = configSchema.parse(data);
        const globalHash = computeGlobalHash(config.global);
        return {
            global: config.global,
            groups: Object.fromEntries(Object.entries(config.groups)
                                             .map(([ name, group ]) => ([
                                                 `${ name }-${ globalHash }`,
                                                 group
                                             ])))
        };
    } catch (error) {
        logger.error(`Configuration Error: ${ (error as Error).message }`);
        process.exit(1);
    }
}

function parseEnv<T extends z.ZodTypeAny>(schema: T): z.infer<T> {
    const parsedEnv = schema.safeParse(process.env);

    if (!parsedEnv.success) {
        console.error('❌ Invalid environment variables:', parsedEnv.error.format());
        process.exit(1);
    }

    return parsedEnv.data;
}

export const appConfig = parseEnv(z.object({
    GENERATED_FILES_ROOT: z.string(),
    TRAEFIK_CONFIG_FOLDER: z.string(),
    CERTIFICATES_TARGET_FOLDER: z.string(),
    CONFIG_FILE_PATH: z.string(),
    TRAEFIK_CONFIG_RELOAD_INTERVAL_SECONDS: z.string().optional().default('300')
                                             .transform(x => parseInt(x))
}));
