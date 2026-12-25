import type { Post } from 'litro:content';

/**
 * The fields of a post that a page renders. Page data is written into the HTML,
 * so return this and not the whole post: a post also carries its HTML and its
 * Markdown source.
 */
export type PostSummary = Pick<Post, 'url' | 'title' | 'date' | 'tags' | 'description'>;

export function toSummary({ url, title, date, tags, description }: Post): PostSummary {
  return { url, title, date, tags, description };
}
