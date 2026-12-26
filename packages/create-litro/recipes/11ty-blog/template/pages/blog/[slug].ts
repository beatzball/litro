import { html } from 'lit';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import { customElement, state } from 'lit/decorators.js';
import { LitroPage } from '@beatzball/litro/runtime';
import { definePageData } from '@beatzball/litro';
import { createError } from 'nitro/h3';
import type { Post } from 'litro:content';
import { getPost, getPosts } from 'litro:content';
import { toSummary, type PostSummary } from '../../src/post-summary.js';
import '../../src/components/litro-footer.js';

export interface PostData {
  post: PostSummary & Pick<Post, 'body'>;
}

function toDate(d: Date | string): Date { return d instanceof Date ? d : new Date(d as string); }

export const pageData = definePageData(async (event) => {
  const slug = event.context.params?.slug ?? '';
  const post = await getPost(slug);
  if (!post) {
    throw createError({ statusCode: 404, message: `Post not found: ${slug}` });
  }
  return { post: { ...toSummary(post), body: post.body } } satisfies PostData;
});

export async function generateRoutes(): Promise<string[]> {
  const posts = await getPosts();
  return posts.map(post => post.url);
}

@customElement('page-blog-slug')
export class BlogPostPage extends LitroPage {
  @state() declare serverData: PostData | null;

  render() {
    const { post } = this.serverData ?? {};
    if (!post) return html`<p>Loading…</p>`;
    // TEMPLATE NOTES — why the markup below is shaped the way it is.
    //
    // These were HTML comments inside the template. An HTML comment is served
    // to every reader, so the prose lives here instead. Each note names the
    // element it belongs to, in markup order.
    //
    // ${unsafeHTML(post.body)}
    //     unsafeHTML renders the Markdown-generated HTML directly.
    //     The content directory is trusted-author-only; do not place
    //     user-submitted or untrusted content here without first
    //     sanitizing with a library such as rehype-sanitize.
    //
    // <litro-footer recipe="{{recipe}}"></litro-footer>
    //     Credit line. Delete this element if you would rather not carry it.
    return html`
      <article>
        <header>
          <h1>${post.title}</h1>
          <time datetime="${toDate(post.date).toISOString()}">${toDate(post.date).toLocaleDateString(undefined, { timeZone: 'UTC' })}</time>
          ${post.tags.length > 0 ? html`
            <ul class="tags">
              ${post.tags.map(tag => html`
                <li><a href="/tags/${tag}">#${tag}</a></li>
              `)}
            </ul>
          ` : ''}
        </header>
        <div class="post-body">
          ${unsafeHTML(post.body)}
        </div>
        <footer>
          <a href="/blog">← Back to Blog</a>
        </footer>
      </article>
      <litro-footer recipe="{{recipe}}"></litro-footer>
    `;
  }
}

export default BlogPostPage;
