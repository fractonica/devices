// A file made on the page, as the browser's download.

export function saveFile(bytes: Uint8Array<ArrayBuffer>, type: string, name: string): void {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** A name for a file: letters, digits and hyphens. */
export const fileWord = (s: string): string => s.replace(/[^A-Za-z0-9_-]+/g, '-');
