import * as fs from 'fs';
import * as path from 'node:path';
import { appConfig } from './config';
import logger from './logger';

export function writeFiles(files: Record<string, string>,
                           groupName: string): Record<string, string> {
    const filesDir = appConfig.GENERATED_FILES_ROOT;
    if (!fs.existsSync(filesDir)) {
        fs.mkdirSync(filesDir, { recursive: true });
    }

    const filePaths: Record<string, string> = {};

    for (const [ key, content ] of Object.entries(files)) {
        const safeKey = key.replace(/[^a-zA-Z0-9-_]/g, '_');
        const filename = `${ groupName }_${ safeKey }`;
        const filepath = path.join(filesDir, filename);
        fs.writeFileSync(filepath, content, { encoding: 'utf8', mode: 0o600 });
        filePaths[key] = filepath;
        logger.info(`Written file for "${ groupName }": ${ filepath }`);
    }

    return filePaths;
}

export function replacePlaceholders(str: string, filesMap: Record<string, string>): string {
    return str.replace(/{{files\.(.+?)}}/g, (match, p1) => filesMap[p1] || match);
}
