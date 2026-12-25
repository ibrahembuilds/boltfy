import { Link } from "react-router-dom";
import { SEO } from "@/components/layout/SEO";
import { PublicHeader } from "@/components/layout/PublicHeader";
import { Footer } from "@/components/layout/Footer";
import { blogPosts, postDate, readingMinutes } from "@/content/posts";

export default function Blog() {
    return (
        <div className="flex min-h-screen flex-col bg-background">
            <SEO title="Blog" description="Short, practical articles about forms, mailing lists and newsletters." />
            <PublicHeader />
            <main className="flex-1 px-4 py-16 sm:px-6 sm:py-20">
                <div className="mx-auto max-w-6xl">
                    <h1 className="text-4xl font-bold tracking-tight text-foreground">Blog</h1>
                    <p className="mt-3 text-lg text-muted-foreground">Practical articles about forms, mailing lists and newsletters.</p>
                    <ul className="mt-12 grid gap-10 md:grid-cols-2 lg:grid-cols-3">
                        {blogPosts.map((post) => (
                            <li key={post.slug}>
                                <Link to={`/blog/${post.slug}`} className="group block">
                                    <img src={post.image} alt="" loading="lazy" className="aspect-[16/10] w-full rounded-xl bg-muted object-cover" />
                                    <p className="mt-4 text-sm text-muted-foreground">
                                        {post.category} · {postDate(post.updated)} · {readingMinutes(post)} min
                                    </p>
                                    <h2 className="mt-2 text-xl font-semibold leading-snug text-foreground group-hover:text-primary">{post.title}</h2>
                                    <p className="mt-2 leading-relaxed text-muted-foreground">{post.excerpt}</p>
                                </Link>
                            </li>
                        ))}
                    </ul>
                </div>
            </main>
            <Footer />
        </div>
    );
}
