import { cp, readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const projectRoot = fileURLToPath(new URL('.', import.meta.url));
const pdfjsRoot = resolve(projectRoot, 'node_modules/pdfjs-dist');
const pdfjsResourceFolders = ['cmaps', 'standard_fonts', 'wasm'];

function pdfjsResources() {
    return {
        name: 'pdfjs-resources',
        configureServer(server) {
            server.middlewares.use(async (request, response, next) => {
                const pathname = new URL(request.url, 'http://localhost').pathname;
                const match = pathname.match(/^\/pdfjs\/web\/(cmaps|standard_fonts|wasm)\/(.+)$/);
                if (!match) return next();

                const [, folder, relativePath] = match;
                const folderPath = resolve(pdfjsRoot, folder);
                const assetPath = resolve(folderPath, decodeURIComponent(relativePath));
                if (!assetPath.startsWith(`${folderPath}${sep}`)) return next();

                try {
                    const contents = await readFile(assetPath);
                    response.setHeader('Content-Type', assetPath.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream');
                    response.end(contents);
                } catch {
                    next();
                }
            });
        },
        async closeBundle() {
            await Promise.all(
                pdfjsResourceFolders.map((folder) =>
                    cp(resolve(pdfjsRoot, folder), resolve(projectRoot, 'dist/pdfjs/web', folder), {
                        recursive: true,
                    }),
                ),
            );
        },
    };
}

export default defineConfig({
    plugins: [pdfjsResources()],
});
