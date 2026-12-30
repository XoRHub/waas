import { describe, expect, it } from 'vitest';
import { creatableTemplates, templateIcon } from './templates';
import type { CatalogImage, WorkspaceTemplate } from '@/types';

const tpl = (name: string, protocol: string): WorkspaceTemplate => ({
  id: name,
  name,
  displayName: name,
  os: 'linux',
  image: `reg/${name}:1`,
  createdAt: '2026-01-01T00:00:00Z',
  protocols: [{ name: protocol, port: 1, default: true }],
});

const img = (name: string, templates: string[]): CatalogImage => ({
  name,
  displayName: name,
  image: `reg/${name}:1`,
  protocols: [],
  enabled: true,
  templates,
});

describe('creatableTemplates', () => {
  // Non-regression for "templates invisible at creation": templates of
  // EVERY protocol must be listed when their image is allowed.
  it('lists kasmvnc, vnc and rdp templates when their images are allowed', () => {
    const templates = [tpl('t-kasm', 'kasmvnc'), tpl('t-vnc', 'vnc'), tpl('t-rdp', 'rdp')];
    const catalog = [img('t-kasm', ['t-kasm']), img('t-vnc', ['t-vnc']), img('t-rdp', ['t-rdp'])];
    expect(creatableTemplates(templates, catalog)).toHaveLength(3);
  });

  it('drops the templates no catalog image approves', () => {
    const templates = [tpl('t-kasm', 'kasmvnc'), tpl('t-vnc', 'vnc')];
    // Catalog without the kasmvnc image (policy restriction).
    const out = creatableTemplates(templates, [img('t-vnc', ['t-vnc'])]);
    expect(out.map((t) => t.name)).toEqual(['t-vnc']);
  });

  it('treats a missing catalog (loading/error) as all-creatable', () => {
    expect(creatableTemplates([tpl('t-kasm', 'kasmvnc')], undefined)).toHaveLength(1);
  });
});

describe('templateIcon', () => {
  const catalog = [
    {
      ...img('cat-vnc', ['t-vnc']),
      discovered: [
        { image: 'reg/other:1', icon: 'other-icon' },
        { image: 'reg/t-vnc:1', icon: 'firefox' },
      ],
    },
  ];

  it('prefers the explicit spec.logo over the catalog icon', () => {
    expect(templateIcon({ ...tpl('t-vnc', 'vnc'), logo: 'https://x/logo.png' }, catalog)).toBe(
      'https://x/logo.png',
    );
  });

  it('falls back to the discovered entry matching the template image', () => {
    expect(templateIcon(tpl('t-vnc', 'vnc'), catalog)).toBe('firefox');
  });

  it('finds the icon on another entry than the one listing the template', () => {
    // Real k3d-dev topology: the template is attributed to a
    // single-image CatalogImage (no discovered list) while the icons
    // live on the registry-mode entry's discovered list.
    const split = [
      img('single', ['t-vnc']),
      { ...img('registry', []), discovered: [{ image: 'reg/t-vnc:1', icon: 'firefox' }] },
    ];
    expect(templateIcon(tpl('t-vnc', 'vnc'), split)).toBe('firefox');
  });

  it('resolves to undefined (OS fallback) when both are absent or the template is gone', () => {
    expect(templateIcon(tpl('t-vnc', 'vnc'), [img('cat-vnc', ['t-vnc'])])).toBeUndefined();
    expect(templateIcon(tpl('t-vnc', 'vnc'), undefined)).toBeUndefined();
    expect(templateIcon(undefined, catalog)).toBeUndefined();
  });
});
