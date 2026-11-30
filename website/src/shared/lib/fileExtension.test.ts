import { describe, expect, it } from 'vitest';

import { fileExtension } from './fileExtension';

describe('fileExtension', () => {
  it('returns short extensions', () => {
    expect(fileExtension('report.pdf')).toBe('pdf');
    expect(fileExtension('archive.tar.gz')).toBe('gz');
    expect(fileExtension('page.html')).toBe('html');
  });

  it('returns null when there is nothing short to show', () => {
    expect(fileExtension('README')).toBeNull();
    expect(fileExtension('.env')).toBeNull();
    expect(fileExtension('trailing.')).toBeNull();
    expect(fileExtension('notes.markdown')).toBeNull();
    expect(fileExtension('v.1 a')).toBeNull();
  });

  it('ignores direction overrides that disguise the extension', () => {
    expect(fileExtension('invoice‮fdp.exe')).toBe('exe');
  });
});
