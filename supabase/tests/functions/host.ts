// Runs the real edge functions (supabase/functions/*/index.ts) in one local
// Deno process, the way Supabase would: each function's Deno.serve() handler is
// captured and served under /<function-name>.
//
// The only things replaced are the network edges: calls to api.resend.com go to
// the stand-in started by stack.mjs. The functions themselves are untouched.
const FAKE_RESEND = Deno.env.get("FAKE_RESEND_URL")!;
const PORT = Number(Deno.env.get("FUNCTIONS_PORT"));
const NAMES = Deno.env.get("FUNCTIONS")!.split(",");

const realFetch = globalThis.fetch;
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://api.resend.com")) {
    return realFetch(url.replace("https://api.resend.com", FAKE_RESEND), init);
  }
  return realFetch(input, init);
}) as typeof fetch;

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
