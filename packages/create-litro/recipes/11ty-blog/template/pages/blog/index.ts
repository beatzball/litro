import { html } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { LitroPage } from '@beatzball/litro/runtime';
import { definePageData } from '@beatzball/litro';
import { getPosts } from 'litro:content';
import { toSummary, type PostSummary } from '../../src/post-summary.js';
import '../../src/components/litro-footer.js';

export interface BlogIndexData {
  posts: PostSummary[];
}

function toDate(d: Date | string): Date { return d instanceof Date ? d : new Date(d as string); }

export const pageData = definePageData(async (_event) => {
  const posts = await getPosts();
  return { posts: posts.map(toSummary) } satisfies BlogIndexData;
});

@customElement('page-blog')
export class BlogIndexPage extends LitroPage {
  @state() declare serverData: BlogIndexData | null;

  render() {
    const { posts = [] } = this.serverData ?? {};
    // TEMPLATE NOTE — the note below was an HTML comment in the template. An
    // HTML comment is served to every reader, so the prose lives here, named by
    // the element it belongs to.
    //
    // <litro-footer recipe="{{recipe}}"></litro-footer>
    //     Credit line. Delete this element if you would rather not carry it.
    return html`
      <main>
        <h1>Blog</h1>
        <ul>
          ${posts.map(post => html`
            <li>
              <a href="${post.url}">${post.title}</a>
              <time datetime="${toDate(post.date).toISOString()}">${toDate(post.date).toLocaleDateString(undefined, { timeZone: 'UTC' })}</time>
              ${post.description ? html`<p>${post.description}</p>` : ''}
            </li>
          `)}
        </ul>
        <a href="/">← Home</a>
      </main>
      <litro-footer recipe="{{recipe}}"></litro-footer>
    `;
  }
}

export default BlogIndexPage;
