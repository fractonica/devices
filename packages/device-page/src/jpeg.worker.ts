// A camera's picture made a JPEG beside the page: on the page's own thread a browser does it when it finds a quiet
// moment, and in a page nobody looks at that is about once a second.
let canvas: OffscreenCanvas | null = null;
addEventListener('message', (e: MessageEvent<{ image: ImageBitmap; width: number; height: number; quality: number }>) => {
  const { image, width, height, quality } = e.data;
  void (async () => {
    let jpeg: ArrayBuffer | null = null;
    try {
      canvas ??= new OffscreenCanvas(width, height);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      canvas.getContext('2d', { alpha: false })!.drawImage(image, 0, 0, width, height);
      jpeg = await (await canvas.convertToBlob({ type: 'image/jpeg', quality })).arrayBuffer();
    } catch {
      // said by the null
    }
    image.close();
    (postMessage as (m: unknown, t: Transferable[]) => void)(jpeg, jpeg ? [jpeg] : []);
  })();
});
