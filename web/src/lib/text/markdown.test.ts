import { describe, expect, it } from 'vitest';
import { stripMarkdownForPreview, toSafeHref } from '@/lib/text/markdown';

describe('stripMarkdownForPreview', () => {
  it('drops bold, italic and bullet markers', () => {
    expect(stripMarkdownForPreview('**bold** and _italic_')).toBe('bold and italic');
    expect(stripMarkdownForPreview('• one\n• two')).toBe('one\ntwo');
  });

  it('drops the underscore spelling of bold that Android and Windows also render', () => {
    expect(stripMarkdownForPreview('__bold__ and **bold** and _italic_')).toBe('bold and bold and italic');
    // The single-underscore italic rule must not eat the outer pair and leave underscores behind.
    expect(stripMarkdownForPreview('__bold__')).toBe('bold');
  });

  it('keeps link labels and drops targets', () => {
    expect(stripMarkdownForPreview('see [docs](https://example.com/x)')).toBe('see docs');
  });

  it('leaves unmatched markers alone', () => {
    expect(stripMarkdownForPreview('2 ** 3 = 8')).toBe('2 ** 3 = 8');
  });

  it('does not strip empty marker pairs (toolbar inserts these while typing)', () => {
    expect(stripMarkdownForPreview('****')).toBe('****');
    expect(stripMarkdownForPreview('__')).toBe('__');
  });
});

describe('toSafeHref', () => {
  it('passes through http, https and mailto', () => {
    expect(toSafeHref('https://example.com')).toBe('https://example.com');
    expect(toSafeHref('  http://example.com  ')).toBe('http://example.com');
    expect(toSafeHref('MAILTO:a@b.com')).toBe('MAILTO:a@b.com');
  });

  it('assumes https for bare domains and paths', () => {
    expect(toSafeHref('example.com/notes')).toBe('https://example.com/notes');
  });

  it('rejects any other scheme', () => {
    expect(toSafeHref('javascript:alert(1)')).toBe('#');
    expect(toSafeHref('data:text/html,<script>')).toBe('#');
    expect(toSafeHref('vbscript:msgbox')).toBe('#');
    expect(toSafeHref(' JaVaScRiPt:alert(1)')).toBe('#');
  });
});
