import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";
import { blogPosts } from "./src/content/posts";

/** Where the site lives, unless VITE_SITE_URL says otherwise. index.html, robots.txt and sitemap.xml all use it. */
const DEFAULT_SITE_URL = "https://boltfy.io";

/** robots.txt and sitemap.xml, written at build time: they named another domain than the pages themselves. */
function siteFiles(siteUrl: string): Plugin {
  return {
    name: "boltfy-site-files",
    apply: "build",
    generateBundle() {
      const pages = ["/", "/blog", "/contact", "/privacy", "/terms"].map((loc) => ({ loc, lastmod: "" }));
      const posts = blogPosts.map((post) => ({ loc: `/blog/${post.slug}`, lastmod: `<lastmod>${post.updated}</lastmod>` }));
      const urls = [...pages, ...posts].map(({ loc, lastmod }) => `  <url><loc>${siteUrl}${loc}</loc>${lastmod}</url>`);
      this.emitFile({
        type: "asset",
        fileName: "sitemap.xml",
        source: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`,
      });
      this.emitFile({ type: "asset", fileName: "robots.txt", source: `User-agent: *\nAllow: /\n\nSitemap: ${siteUrl}/sitemap.xml\n` });
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const siteUrl = new URL(env.VITE_SITE_URL || DEFAULT_SITE_URL).origin;
  // Vite reads these again for import.meta.env and for %VITE_…% in index.html, so both always have a value.
  process.env.VITE_SITE_URL = siteUrl;
  process.env.VITE_SUPPORT_EMAIL = env.VITE_SUPPORT_EMAIL || `support@${new URL(siteUrl).hostname.replace(/^www\./, "")}`;

  return {
    server: {
      host: "::",
      port: 8080,
    },
    plugins: [react(), siteFiles(siteUrl), mode === "development" && componentTagger()].filter(Boolean),
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    build: {
      rollupOptions: {
        output: {
          // Vendor code changes rarely; app code on every deploy. Separate chunks let
          // returning visitors keep the vendor files in their cache.
          manualChunks(id) {
            if (!id.includes("node_modules")) return undefined;
            if (/node_modules\/(react|react-dom|react-router|react-router-dom|scheduler)\//.test(id)) return "react-vendor";
            if (id.includes("/@supabase/")) return "supabase";
            if (id.includes("/@radix-ui/")) return "radix";
            return undefined;
          },
        },
      },
    },
  };
});
