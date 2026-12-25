// Photos of forms often arrive sideways. These helpers turn them upright before they are read.
import type { Turn } from "../types";


export const isImage = (file: File) => file.type.startsWith("image/");

export const addTurn = (turn: Turn, by: 90 | -90): Turn => ((turn + by + 360) % 360) as Turn;

export function turnedSize(width: number, height: number, turn: Turn): [number, number] {
  return turn === 90 || turn === 270 ? [height, width] : [width, height];
}

// A new JPEG of the picture, turned clockwise. Any camera orientation tag is applied first,
// so what is sent to be read matches what the reviewer sees.
export async function rotateImage(file: File, turn: Turn, maxSide = Infinity): Promise<File> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);

  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = turnedSize(width, height, turn);
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff"; // JPEG has no transparency
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate((turn * Math.PI) / 180);
  context.drawImage(bitmap, -width / 2, -height / 2, width, height);
  bitmap.close();

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
  if (!blob) throw new Error(`Could not turn ${file.name}.`);
  // The name stays, because records point to their scan by name.
  return new File([blob], file.name, { type: "image/jpeg" });
}
