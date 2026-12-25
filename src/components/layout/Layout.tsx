import { ReactNode, useState } from "react";
import { Sidebar } from "./Sidebar";
import { Button } from "@/components/ui/button";
import { Menu } from "lucide-react";
import { BrandLogo } from "./BrandLogo";
import { Link, useLocation } from "react-router-dom";
import { SEO } from "./SEO";
import { cn } from "@/lib/utils";

interface LayoutProps {
  children: ReactNode;
}

export function Layout({ children }: LayoutProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const section = useLocation().pathname.split("/")[1] ?? "";

  return (
    <div className="min-h-screen bg-background">
      <SEO title={section.charAt(0).toUpperCase() + section.slice(1)} noIndex />
      <Sidebar
        mobileOpen={mobileMenuOpen}
        onMobileClose={() => setMobileMenuOpen(false)}
        collapsed={collapsed}
        onCollapse={() => setCollapsed(!collapsed)}
      />

      {/* Mobile Header */}
      <header className="fixed top-0 left-0 right-0 z-30 md:hidden bg-background/80 backdrop-blur-lg border-b border-border">
        <div className="flex items-center justify-between h-14 px-4">
          <Link to="/dashboard" className="flex items-center gap-2">
            <BrandLogo size="sm" />
          </Link>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Open the menu"
            onClick={() => setMobileMenuOpen(true)}
            className="text-foreground"
          >
            <Menu className="h-5 w-5" />
          </Button>
        </div>
      </header>

      {/* Main Content */}
      <main className={cn(
        "min-h-screen pt-14 md:pt-0 transition-all duration-300",
        collapsed ? "md:ml-16" : "md:ml-64"
      )}>
        <div className="p-4 md:p-8">
          {children}
        </div>
      </main>
    </div>
  );
}
