/**
 * Copyright 2026 One Work
 */

async function loadClipboardPng(getUrl: () => string | Promise<string>): Promise<Blob> {
  const response = await fetch(await getUrl());
  if (!response.ok) throw new Error(`Could not read image (HTTP ${response.status})`);

  const image = await response.blob();
  if (image.type === 'image/png') return image;

  const bitmap = await createImageBitmap(image);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not create canvas context');
    context.drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close();
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob((png) => {
      if (png) resolve(png);
      else reject(new Error('Could not encode image as PNG'));
    }, 'image/png');
  });
}

export async function copyImageToClipboard(getUrl: () => string | Promise<string>): Promise<void> {
  if (typeof navigator.clipboard?.write !== 'function' || typeof ClipboardItem === 'undefined') {
    throw new Error('Image clipboard is unavailable in this browser context');
  }

  // Start the write during the click, before fetching or converting the image.
  const png = loadClipboardPng(getUrl);
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
  } catch (error) {
    // The browser can reject a write before consuming its data promise.
    void png.catch(() => {});
    throw error;
  }
}
