import { useEffect } from "react";

interface SEOProps {
    title: string;
    description?: string;
    keywords?: string;
    image?: string;
    type?: string;
    /** Keep the page out of search results (personal links, missing pages). */
    noIndex?: boolean;
    /** Use the title as it is, without the name of the site (a customer's own form). */
    plainTitle?: boolean;
}

const DESCRIPTION = "Build forms, collect responses and subscribers, and send newsletters to the people who signed up. No code needed.";

function setMeta(attribute: "name" | "property", key: string, content: string) {
    let tag = document.querySelector(`meta[${attribute}="${key}"]`);
    if (!tag) {
        tag = document.createElement("meta");
        tag.setAttribute(attribute, key);
        document.head.appendChild(tag);
    }
    tag.setAttribute("content", content);
}

/** The public address of the site: taken from the canonical link in index.html, the one place that names it. */
const siteOrigin = (() => {
    const href = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href;
    return href ? new URL(href).origin : window.location.origin;
})();

export const SEO = ({ title, description = DESCRIPTION, keywords, image = "/icon-512.png", type = "website", noIndex = false, plainTitle = false }: SEOProps) => {
    useEffect(() => {
        document.title = plainTitle || title.includes("Boltfy") ? title : `${title} | Boltfy`;

        // Every page named the home page as its canonical address, which tells
        // search engines to leave the page itself (every blog post) out.
        const url = siteOrigin + window.location.pathname;
        document.querySelector('link[rel="canonical"]')?.setAttribute("href", url);

        const picture = new URL(image, siteOrigin).href; // previews need a full address
        setMeta("name", "description", description);
        if (keywords) setMeta("name", "keywords", keywords);
        setMeta("name", "robots", noIndex ? "noindex" : "index, follow, max-image-preview:large");
        setMeta("property", "og:title", title);
        setMeta("property", "og:description", description);
        setMeta("property", "og:image", picture);
        setMeta("property", "og:url", url);
        setMeta("property", "og:type", type);
        setMeta("name", "twitter:title", title);
        setMeta("name", "twitter:description", description);
        setMeta("name", "twitter:image", picture);
    }, [title, description, image, type, keywords, noIndex, plainTitle]);

    return null;
};
