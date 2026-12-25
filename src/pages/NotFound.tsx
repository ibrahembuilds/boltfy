import { Link } from "react-router-dom";
import { SEO } from "@/components/layout/SEO";

const NotFound = () => {
  return (
    <div className="flex min-h-screen items-center justify-center bg-muted">
      <SEO title="Page not found" noIndex />
      <div className="p-6 text-center">
        <h1 className="mb-4 text-4xl font-bold">404</h1>
        <p className="mb-4 text-xl text-muted-foreground">This page does not exist.</p>
        <Link to="/" className="text-primary underline hover:text-primary/90">
          Go to the home page
        </Link>
      </div>
    </div>
  );
};

export default NotFound;
