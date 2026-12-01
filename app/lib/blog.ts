import { sql } from '@vercel/postgres';
import { notFound } from 'next/navigation';
import { unstable_cache } from 'next/cache';
import { cache } from 'react';

export type BlogPost = {
    id: string;
    title: string;
    excerpt: string;
    content: string;
    tags: string[];
    published_at: Date;
    updated_at?: Date;
    created_at: Date;
    slug: string;
    language: string;
    author: string;
    translated_from?: string | null;
};

export type PaginationParams = {
    page?: number;
    tag?: string;
    limit?: number;
    locale?: string;
};

export type PaginationResult = {
    posts: BlogPost[];
    allTags: string[];
    totalPages: number;
    currentPage: number;
    totalPosts: number;
};

async function fetchBlogPosts({ page = 1, tag, limit = 9, locale = 'zh-TW' }: PaginationParams): Promise<PaginationResult> {
    const offset = (page - 1) * limit;
    const language = locale === 'en' ? 'en' : 'zh-TW';

    try {
        // Count total posts
        let countResult;
        if (tag) {
            countResult = await sql`
        SELECT COUNT(*) as total
        FROM blog_posts
        WHERE status = 'published' AND (published_at IS NULL OR published_at <= NOW()) AND language = ${language} AND tags @> jsonb_build_array(${tag}::text)
      `;
        } else {
            countResult = await sql`
        SELECT COUNT(*) as total
        FROM blog_posts
        WHERE status = 'published' AND (published_at IS NULL OR published_at <= NOW()) AND language = ${language}
      `;
        }

        const totalPosts = parseInt(countResult.rows[0].total as string);
        const totalPages = Math.ceil(totalPosts / limit);

        // Fetch posts
        let postsResult;
        if (tag) {
            postsResult = await sql`
        SELECT id, title, LEFT(content, 200) as excerpt, content, tags, published_at, created_at, slug, language, author
        FROM blog_posts
        WHERE status = 'published' AND (published_at IS NULL OR published_at <= NOW()) AND language = ${language} AND tags @> jsonb_build_array(${tag}::text)
        ORDER BY published_at DESC
        LIMIT ${limit} OFFSET ${offset}
      `;
        } else {
            postsResult = await sql`
        SELECT id, title, LEFT(content, 200) as excerpt, content, tags, published_at, created_at, slug, language, author
        FROM blog_posts
        WHERE status = 'published' AND (published_at IS NULL OR published_at <= NOW()) AND language = ${language}
        ORDER BY published_at DESC
        LIMIT ${limit} OFFSET ${offset}
      `;
        }

        // Fetch tags, most used first: the list page shows only the top few by default
        const tagsResult = await sql`
      SELECT tag, COUNT(*) AS uses
      FROM blog_posts, jsonb_array_elements_text(tags) AS tag
      WHERE status = 'published' AND (published_at IS NULL OR published_at <= NOW()) AND language = ${language}
      GROUP BY tag
      ORDER BY uses DESC, tag
    `;
        const allTags = tagsResult.rows.map(row => row.tag);

        return {
            posts: postsResult.rows as BlogPost[],
            allTags,
            totalPages,
            currentPage: page,
            totalPosts
        };
    } catch (error) {
        console.error('Failed to fetch blog posts:', error);
        throw new Error('Failed to fetch blog posts');
    }
}

// 列表資料快取一小時：列表頁因讀 searchParams 是動態頁，沒有這層快取時每個請求（含爬蟲抓的 ?tag=）
// 都會查資料庫、喚醒休眠中的運算。查詢失敗會丟錯，不會被快取。
export const getBlogPosts = unstable_cache(fetchBlogPosts, ['blog-posts'], { revalidate: 3600 });

// 查詢失敗要丟錯，不能回傳 null：頁面設了 revalidate，null 會被當成 404 快取一小時。
// cache() 讓 generateMetadata 和頁面本體在同一次請求只查一次。
export const getBlogPost = cache(async (slug: string, locale: string = 'zh-TW'): Promise<BlogPost | null> => {
    const language = locale === 'en' ? 'en' : 'zh-TW';
    const result = await sql`
      SELECT *, LEFT(content, 200) as excerpt FROM blog_posts
      WHERE slug = ${slug} AND language = ${language} AND status = 'published' AND (published_at IS NULL OR published_at <= NOW())
    `;
    return (result.rows[0] as BlogPost) || null;
});

// 找出同一篇文章的另一語言版本 slug，供 hreflang alternate 標籤使用
export async function getAlternateLanguageSlug(post: BlogPost): Promise<{ locale: string; slug: string } | null> {
    try {
        if (post.language === 'en' && post.translated_from) {
            const result = await sql`
        SELECT slug FROM blog_posts
        WHERE id = ${post.translated_from} AND status = 'published' AND (published_at IS NULL OR published_at <= NOW())
      `;
            if (result.rows[0]) return { locale: 'zh-TW', slug: result.rows[0].slug };
            return null;
        }

        const result = await sql`
      SELECT slug FROM blog_posts
      WHERE translated_from = ${post.id} AND language = 'en' AND status = 'published' AND (published_at IS NULL OR published_at <= NOW())
    `;
        if (result.rows[0]) return { locale: 'en', slug: result.rows[0].slug };
        return null;
    } catch (error) {
        console.error('Failed to fetch alternate language slug:', error);
        throw error; // 文章頁有 revalidate，吞掉錯誤會把缺 hreflang 的頁面快取一小時
    }
}

export type PostLink = { slug: string; title: string; published_at: Date; created_at: Date; excerpt?: string };

// 首頁「最新文章」用；資料庫連不上時回傳空陣列，讓首頁照常產生
export async function getLatestPosts(locale: string, limit = 3): Promise<PostLink[]> {
    const language = locale === 'en' ? 'en' : 'zh-TW';
    try {
        const result = await sql`
      SELECT slug, title, published_at, created_at, LEFT(content, 200) as excerpt
      FROM blog_posts
      WHERE status = 'published' AND (published_at IS NULL OR published_at <= NOW()) AND language = ${language}
      ORDER BY published_at DESC
      LIMIT ${limit}
    `;
        return result.rows as PostLink[];
    } catch (error) {
        console.error('Failed to fetch latest posts:', error);
        return [];
    }
}

// 文章頁底部的內部連結：共用標籤最多的幾篇，加上時間上的前後一篇。
// 前後篇讓每篇文章至少被相鄰文章連到，不必只靠列表分頁被找到。
export async function getPostNeighbours(post: BlogPost, limit = 4): Promise<{ related: PostLink[]; newer: PostLink | null; older: PostLink | null }> {
    const tagsJson = JSON.stringify(Array.isArray(post.tags) ? post.tags : []);
    try {
        const [related, newer, older] = await Promise.all([
            sql`
        SELECT slug, title, published_at, created_at
        FROM blog_posts p
        WHERE status = 'published' AND (published_at IS NULL OR published_at <= NOW()) AND language = ${post.language} AND id <> ${post.id}
        ORDER BY (
          SELECT COUNT(*) FROM jsonb_array_elements_text(p.tags) AS t
          WHERE t IN (SELECT jsonb_array_elements_text(${tagsJson}::jsonb))
        ) DESC, published_at DESC
        LIMIT ${limit}
      `,
            sql`
        SELECT slug, title, published_at, created_at
        FROM blog_posts
        WHERE status = 'published' AND published_at <= NOW() AND language = ${post.language} AND id <> ${post.id}
          AND published_at > (SELECT published_at FROM blog_posts WHERE id = ${post.id})
        ORDER BY published_at ASC
        LIMIT 1
      `,
            sql`
        SELECT slug, title, published_at, created_at
        FROM blog_posts
        WHERE status = 'published' AND language = ${post.language} AND id <> ${post.id}
          AND published_at < (SELECT published_at FROM blog_posts WHERE id = ${post.id})
        ORDER BY published_at DESC
        LIMIT 1
      `,
        ]);
        return {
            related: related.rows as PostLink[],
            newer: (newer.rows[0] as PostLink) || null,
            older: (older.rows[0] as PostLink) || null,
        };
    } catch (error) {
        console.error('Failed to fetch post neighbours:', error);
        throw error; // 同上：不要把缺少延伸閱讀的頁面快取起來
    }
}
