import { Config } from './config';
import { deploy } from './deploy';
import { replacePlaceholders, writeFiles } from './fileManager';
import logger from './logger';
import { escapeRegex, runCommand } from './utils';

export async function certificateExists(certName: string, expectedDomains: string[]) {
    try {
        const { stdout } = await runCommand('certbot', ['certificates'], process.env);
        const regex = new RegExp(`Certificate Name:\\s*${certName}([\\s\\S]*?)(?=Certificate Name:|$)`,
            'i');
        const match = stdout.match(regex);
        if (!match) {
            return false;
        }
        const certBlock = match[1];
        
        // Extract the actual domains from the certificate
        const domainsMatch = certBlock.match(/Domains:\s*(.+)/i);
        if (!domainsMatch) {
            return false;
        }
        
        // Parse the domains from the certificate (they're space-separated)
        const actualDomains = domainsMatch[1].trim().split(/\s+/);
        
        // Check if the sets of domains match exactly
        const expectedSet = new Set(expectedDomains);
        const actualSet = new Set(actualDomains);
        
        if (expectedSet.size !== actualSet.size) {
            return false;
        }
        
        for (const domain of expectedDomains) {
            if (!actualSet.has(domain)) {
                return false;
            }
        }
        
        return true;
    } catch (error: any) {
        console.error(`Error checking certificate existence: ${error.message}`);
        return false;
    }
}

/**
 * Issues a certificate for a specific group.
 */
export async function issueCertificate(config: Config,
    groupName: string): Promise<void> {

    const group = config.groups[groupName];
    const filesMap = getFilesMap(config, groupName);
    const envVars = getEnvVars(config, groupName, filesMap);

    const args: string[] = [
        'certonly',
        ...(group.isAuthenticator3rdParty
            ? ['--authenticator', group.authenticator]
            : [`--${group.authenticator}`]),
        '--agree-tos',
        '--non-interactive',
        '--no-random-sleep-on-renew',
        '--expand',
        '--keep',
        '-v'
    ];

    if (config.global.options) {
        for (const { key, value } of config.global.options) {
            if (typeof value === 'boolean') {
                if (value) {
                    args.push(`--${key}`);
                }
            } else {
                args.push(`--${key}`, `${value}`);
            }
        }
    }

    if (group.options) {
        for (const { key, value } of group.options) {
            if (typeof value === 'string') {
                args.push(`--${key}`, replacePlaceholders(value, filesMap));
            } else if (value) {
                args.push(`--${key}`);
            }
        }
    }

    group.domains.forEach(domain => {
        args.push('-d', domain);
    });

    args.push('--cert-name', groupName);

    if (config.global.server) {
        args.push('--server', config.global.server);
    }
    if (config.global.email) {
        args.push('--email', config.global.email);
    }
    if (config.global.eab_kid && config.global.eab_hmac_key) {
        args.push('--eab-kid', config.global.eab_kid, '--eab-hmac-key', config.global.eab_hmac_key);
    }

    logger.info(`Issuing certificate for "${groupName}": certbot ${args.join(' ')}`);

    try {
        await runCommand('certbot', args, envVars);
        await deploy([groupName], config);
        logger.info(`Certificate issued successfully for "${groupName}".`);
    } catch (error) {
        logger.error(`Failed to issue certificate for "${groupName}": ${(error as Error).message}`);
        process.exit(1);
    }
}

/**
 * Renews a specific certificate by cert-name.
 */
export async function renewCertificate(config: Config, groupName: string): Promise<void> {
    const group = config.groups[groupName];
    const filesMap = getFilesMap(config, groupName);
    const envVars = getEnvVars(config, groupName, filesMap);

    if (group.files) {
        const writtenFiles = writeFiles(group.files, groupName);
        // Update filesMap with the actual file paths
        Object.assign(filesMap, writtenFiles);
    }

    const args = [
        'renew',
        '--cert-name',
        groupName,
        '--non-interactive',
        '--no-random-sleep-on-renew'
    ];

    if (group.isAuthenticator3rdParty) {
        args.push('--authenticator', group.authenticator);
    }

    if (group.options) {
        for (const { key, value } of group.options) {
            if (typeof value === 'string') {
                args.push(`--${key}`, replacePlaceholders(value, filesMap));
            } else if (value) {
                args.push(`--${key}`);
            }
        }
    }

    logger.info(`Attempting to renew certificate "${groupName}": certbot ${args.join(' ')}`);

    try {
        const { stdout } = await runCommand('certbot', args, envVars);

        if (stdout.includes('Certificate not yet due for renewal')) {
            logger.info(`Certificate "${groupName}" is not due for renewal.`);
        } else if (stdout.includes('Congratulations! Your certificate and chain have been saved') || stdout.includes('Congratulations, all renewals succeeded')) {
            logger.info(`Certificate "${groupName}" renewed successfully.`);
            await deploy([groupName], config);
        } else {
            logger.info(`No renewal action taken for certificate "${groupName}".`);
        }
    } catch (error) {
        logger.error(`Failed to renew certificate "${groupName}": ${(error as Error).message}`);
        process.exit(1);
    }
}

/**
 * Renews all certificates by iterating over roups and renewing each one.
 */
export async function renewCertificates(config: Config): Promise<void> {
    logger.info(`Starting certificate renewal process for all groups.`);

    for (const name of Object.keys(config.groups)) {
        logger.info(`Processing renewal for "${name}".`);
        await renewCertificate(config, name);
    }

    logger.info(`Certificate renewal process completed.`);
}

export async function revokeUnknownCertificates(config: Config) {
    const { stdout } = await runCommand('certbot', ['certificates'], process.env);
    const matches = stdout.matchAll(/Certificate Name:\s*(.*)/ig);
    const issuedCertificates: string[] = [];
    for (const match of matches) {
        issuedCertificates.push(match[1]);
    }
    const knownCertificates = Object.keys(config.groups);
    const unknownCertificates = issuedCertificates.filter(x => !knownCertificates.includes(x));
    if (unknownCertificates.length > 0) {
        logger.info(`Found unknown certificates, revoking: ${unknownCertificates.join(', ')}`);
        for (const unknownCertificate of unknownCertificates) {
            await runCommand('certbot',
                [
                    'revoke',
                    '--non-interactive',
                    '--delete-after-revoke',
                    '--cert-name',
                    unknownCertificate
                ],
                process.env);
        }
    }
}

function getFilesMap(config: Config, groupName: string) {
    const group = config.groups[groupName];
    const filesMap: Record<string, string> = {};
    if (group?.files) {
        for (const [key, value] of Object.entries(group.files)) {
            filesMap[key] = replacePlaceholders(value, filesMap);
        }
    }
    return filesMap;
}

function getEnvVars(config: Config, groupName: string, filesMap: Record<string, string>) {
    const group = config.groups[groupName];

    const envVars: NodeJS.ProcessEnv = { ...process.env };
    if (group?.env) {
        for (const [key, value] of Object.entries(group.env)) {
            envVars[key] = replacePlaceholders(value, filesMap);
        }
    }
    return envVars;
}