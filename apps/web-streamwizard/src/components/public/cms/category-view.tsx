import type { CategoryPageData } from "@/lib/cms/list-pages";
import { PostListGrid } from "./post-list-grid";

/** A category's name, description and everything in it, blog posts and guides together. */
export function CategoryView({ category, list, path }: CategoryPageData) {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="container mx-auto px-4 pt-16 md:pt-20">
        <div className="mx-auto max-w-3xl text-center [overflow-wrap:anywhere]">
          <p className="text-sm text-muted-foreground">Category</p>
          <h1 className="mt-3 text-balance text-4xl font-bold tracking-tight sm:text-5xl">{category.name}</h1>
          {category.description && (
            <p className="mx-auto mt-6 max-w-2xl text-pretty text-lg text-muted-foreground">{category.description}</p>
          )}
        </div>
      </header>

      <section className="container mx-auto px-4 py-16" aria-labelledby="category-posts">
        <h2 id="category-posts" className="sr-only">
          Everything about {category.name}
        </h2>
        <PostListGrid
          list={list}
          path={path}
          label={`Pages about ${category.name}`}
          empty="Nothing here right now. New posts about this show up here."
          centered
        />
      </section>
    </div>
  );
}
