// An integration that claims `/` too (§6 check 2). Its route carries
// `origin: 'external'`, so the guard has to report it by origin, type and file.
export default function competitor() {
  return {
    name: 'competitor',
    hooks: {
      'astro:config:setup'({ injectRoute }: { injectRoute: (route: { entrypoint: string; pattern: string }) => void }) {
        injectRoute({ pattern: '/', entrypoint: new URL('./competitor-endpoint.ts', import.meta.url).pathname });
      },
    },
  };
}
