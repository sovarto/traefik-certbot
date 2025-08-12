import { spawn } from 'child_process';
import crypto from 'crypto';
import { Config } from './config';

/**
 * Executes a command with real-time streaming of stdout and stderr.
 */
export function runCommand(command: string, args: string[], envVars: NodeJS.ProcessEnv): Promise<{
    stdout: string;
    stderr: string
}> {
    return new Promise((resolve, reject) => {
        const cmd = spawn(command, args, { env: envVars });

        let stdout = '';
        let stderr = '';

        cmd.stdout.on('data', (data) => {
            const text = data.toString();
            process.stdout.write(text);
            stdout += text;
        });

        cmd.stderr.on('data', (data) => {
            const text = data.toString();
            process.stderr.write(text);
            stderr += text;
        });

        cmd.on('close', (code) => {
            if (code === 0) {
                resolve({ stdout, stderr });
            } else {
                reject(new Error(`Command "${ command } ${ args.join(' ') }" exited with code ${ code }`));
            }
        });
    });
}


export function escapeRegex(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); // Escapes all regex special characters
}

export function computeGlobalHash(globalConfig: Config['global']): string {
    const data = {
        email: globalConfig.email,
        server: globalConfig.server,
        eab_kid: globalConfig.eab_kid,
        eab_hmac_key: globalConfig.eab_hmac_key
    };
    const hash = crypto.createHash('sha256');
    hash.update(JSON.stringify(data));
    return hash.digest('hex').substring(0, 8);
}
