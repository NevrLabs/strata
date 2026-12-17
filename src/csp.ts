/**
 * §8: the only inline scripts allowed are Starlight's own, by hash. This list is
 * fixed in source, so a `<script>` injected into a page is never allowed, whatever
 * its body. `scripts/csp-hashes.mjs` fails CI when a rendered page carries an
 * inline script that is not listed here (a Starlight upgrade): it prints the hash
 * to review and add.
 */
export const SCRIPT_HASHES = [
  "'sha256-7eCV4jtsr4t4knb3c4FCRPeu7GGZeOUGE3XvWix0XOQ='",
  "'sha256-CucRf0bf0xYD/oKdMuRRn1yhi9AJeUlkP4LSbkp47Ls='",
  "'sha256-KlZkdHxmrRHt+mv1AZRcT7TvJ61R9Xycxhif1mu0ma8='",
  "'sha256-R8iDu/pf2P2WuPQA4WuXQdxCVa0ECpeFFh5KupdMDdI='",
  "'sha256-VgrgcKBvIM3XpiLJ6fEv1Vy6YHBwlKLkYtFdfBMouTo='",
  "'sha256-hP48sUywTAXyg22qvpdOC/cYIA8MfPdKEbPC/mvGk4M='",
  "'sha256-ucPfdYc9FPIvbmnn9ECv3eLKYLt8/heMPFQ+hNTn6jY='",
  "'sha256-wX2yOADeV+NMngflD5uYi3vl50SHC4sfM1EmylVjlX4='",
  "'sha256-yiTapURQAzVYqJIJXL03Gepg/022hHZUVvS4f8isCN8='",
  // Starlight's theme script as a newer esbuild minifies it (template-literal strings, 802
  // chars; the consumer job on 2026-12-17, PR #61 — reviewed: the theme key in localStorage,
  // `data-theme` on <html>, the `starlight-theme-select` element, nothing else). The same script
  // in its older minification is one of the entries above; both stay, so a site built by either
  // toolchain keeps its theme toggle.
  "'sha256-ouQU14NtEb8CeI9AWOob7LOC+0guh4HHNPUznftIIRg='",
  // Strata's own `src/components/Search.astro` script, which Astro inlines (small module).
  "'sha256-Uctxs34NXfgqsQm/inh6yVkXhXAa7UWMkd2bqg7x/R0='",
];

export const CSP = [
  "default-src 'self'",
  ['script-src', "'self'", ...SCRIPT_HASHES].join(' '),
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "base-uri 'none'",
  "object-src 'none'",
].join('; ');
