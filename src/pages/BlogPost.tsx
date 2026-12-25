import type { ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SEO } from "@/components/layout/SEO";
import { PublicHeader } from "@/components/layout/PublicHeader";
import { Footer } from "@/components/layout/Footer";
import { useToast } from "@/hooks/use-toast";
import { blogPosts, postDate, readingMinutes, type PostBlock } from "@/content/posts";
import { SITE_URL } from "@/lib/site";
import NotFound from "./NotFound";

/** Text with [words](https://address) turned into links. */
function withLinks(text: string): ReactNode[] {
    return text.split(/(\[[^\]]+\]\(https:\/\/[^)\s]+\))/).map((part, i) => {
        const link = /^\[([^\]]+)\]\((https:\/\/[^)\s]+)\)$/.exec(part);
        return link ? (
            <a key={i} href={link[2]} className="text-primary underline underline-offset-4">
                {link[1]}
            </a>
        ) : (
            part
        );
    });
}

function Block({ block }: { block: PostBlock }) {
    if ("h" in block) return <h2 className="pt-6 text-2xl font-semibold tracking-tight text-foreground">{block.h}</h2>;
    if ("list" in block) {
        return (
            <ul className="list-disc space-y-2 pl-6">
                {block.list.map((item) => (
                    <li key={item}>{withLinks(item)}</li>
                ))}
            </ul>
        );
    }
    return <p>{withLinks(block.p)}</p>;
}

export default function BlogPost() {
    const { slug } = useParams();
    const { toast } = useToast();
    const post = blogPosts.find((p) => p.slug === slug);
    if (!post) return <NotFound />;

    const url = `${SITE_URL}/blog/${post.slug}`;
    const share = [
        { name: "LinkedIn", href: `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}` },
        { name: "X", href: `https://twitter.com/intent/tweet?text=${encodeURIComponent(post.title)}&url=${encodeURIComponent(url)}` },
        { name: "Facebook", href: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}` },
    ];

    const copyLink = async () => {
        try {
            await navigator.clipboard.writeText(url);
            toast({ title: "Link copied" });
        } catch {
            toast({ title: "Could not copy the link", description: url, variant: "destructive" });
        }
    };

    return (
        <div className="flex min-h-screen flex-col bg-background">
            <SEO title={post.title} description={post.excerpt} image={post.image} type="article" />
            <PublicHeader />
            <main className="flex-1 px-4 py-12 sm:px-6 sm:py-16">
                <article className="mx-auto max-w-2xl">
                    <Link to="/blog" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
                        <ArrowLeft className="h-4 w-4" />
                        All articles
                    </Link>
                    <h1 className="mt-8 text-balance text-4xl font-bold leading-tight tracking-tight text-foreground">{post.title}</h1>
                    <p className="mt-4 text-sm text-muted-foreground">
                        {post.category} · Updated {postDate(post.updated)} · {readingMinutes(post)} min
                    </p>
                    <img src={post.image} alt="" className="mt-8 aspect-[2/1] w-full rounded-xl bg-muted object-cover" />
                    <div className="mt-10 space-y-5 text-lg leading-relaxed text-foreground/90">
                        {post.body.map((block, i) => (
                            <Block key={i} block={block} />
                        ))}
                    </div>
                    <div className="mt-14 flex flex-wrap items-center gap-x-5 gap-y-3 border-t border-border pt-6 text-sm">
                        <Button variant="outline" size="sm" className="gap-2" onClick={copyLink}>
                            <Link2 className="h-4 w-4" />
                            Copy link
                        </Button>
                        {share.map(({ name, href }) => (
                            <a key={name} href={href} target="_blank" rel="noopener noreferrer" className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
                                Share on {name}
                            </a>
                        ))}
                    </div>
                </article>
            </main>
            <Footer />
        </div>
    );
}
