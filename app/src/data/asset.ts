/** A file the app ships in public/, under the base path it is served from: `/` in the native app and dev, `/app/` for the web build
 *  at tpbus.hinoka.org/app (vite --base). Paths are written root-absolute (`/geo/crossings.json`); with base `/` they come back unchanged. */
export const asset = (path: string): string => import.meta.env.BASE_URL.replace(/\/$/, '') + path;
