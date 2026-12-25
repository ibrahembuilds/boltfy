// Runs the real edge functions (supabase/functions/*/index.ts) in one local
// Deno process, the way Supabase would: each function's Deno.serve() handler is
// captured and served under /<function-name>.
//
// The functions themselves are untouched; USESEND_BASE_URL points them at the
// stand-in started by stack.mjs.
const PORT = Number(Deno.env.get("FUNCTIONS_PORT"));
const NAMES = Deno.env.get("FUNCTIONS")!.split(",");

// Supabase's way to keep working after the response. "/__settled" lets a test
// wait for that work.
const background = new Set<Promise<unknown>>();
(globalThis as Record<string, unknown>).EdgeRuntime = {
  waitUntil(p: Promise<unknown>) {
    background.add(p);
    p.finally(() => background.delete(p));
  },
};

type Handler = (req: Request) => Response | Promise<Response>;
const handlers = new Map<string, Handler>();
const realServe = Deno.serve;
let loading = "";
Object.defineProperty(Deno, "serve", {
  configurable: true,
  value: (handler: Handler) => {
    handlers.set(loading, handler);
    return { finished: Promise.resolve() };
  },
});
for (const name of NAMES) {
  loading = name;
  await import(new URL(`../../functions/${name}/index.ts`, import.meta.url).href);
}

realServe({ port: PORT, hostname: "127.0.0.1", onListen: () => console.log("functions ready") }, async (req) => {
  const name = new URL(req.url).pathname.split("/")[1];
  if (name === "__settled") {
    await Promise.allSettled([...background]);
    return new Response("ok");
  }
  const handler = handlers.get(name);
  return handler ? handler(req) : new Response("no such function", { status: 404 });
});
