import { safeFilename } from './safeFilename';

// Short extension for a file tile, e.g. "pdf"; null when there is none to show.
// Dotfiles such as ".env" have no extension.
export function fileExtension(name: string): string | null {
  const match = /.\.([^.\s]{1,4})$/.exec(safeFilename(name));
  return match ? match[1] : null;
}
