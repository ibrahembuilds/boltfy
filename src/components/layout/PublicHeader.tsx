import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { ModeToggle } from "@/components/mode-toggle";
import { useAuth } from "@/contexts/AuthContext";
import { BrandLogo } from "./BrandLogo";

const links = [
  { href: "/#features", label: "Features" },
  { href: "/#demo", label: "Try it" },
  { href: "/#questions", label: "Questions" },
  { href: "/blog", label: "Blog" },
];

/** The bar at the top of the public pages. */
export function PublicHeader() {
  const { user } = useAuth();
  return (
    <header className="sticky top-0 z-40 border-b border-border bg-background/90 backdrop-blur">
      <nav aria-label="Main" className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <Link to="/" aria-label="Boltfy, home page">
          <BrandLogo size="sm" />
        </Link>
        <div className="hidden items-center gap-7 md:flex">
          {links.map(({ href, label }) => (
            <Link key={href} to={href} className="text-sm font-medium text-muted-foreground transition-colors hover:text-foreground">
              {label}
            </Link>
          ))}
        </div>
        <div className="flex items-center gap-1 sm:gap-2">
          {user ? (
            <Button asChild size="sm">
              <Link to="/dashboard">Dashboard</Link>
            </Button>
          ) : (
            <>
              <Button asChild variant="ghost" size="sm">
                <Link to="/login">Log in</Link>
              </Button>
              <Button asChild size="sm">
                <Link to="/signup">Sign up</Link>
              </Button>
            </>
          )}
          <ModeToggle />
        </div>
      </nav>
    </header>
  );
}
