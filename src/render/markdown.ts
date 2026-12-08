import MarkdownIt from 'markdown-it';

const ALLOWED_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

const md = new MarkdownIt({ html: false, linkify: false });

// K4: relative links and an explicit scheme allowlist only.
md.validateLink = (url) => {
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) return true;
  try {
    return ALLOWED_SCHEMES.has(new URL(url).protocol);
  } catch {
    return false;
  }
};

export const renderMarkdown = (body: string): string => md.render(body);
