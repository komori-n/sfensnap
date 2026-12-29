/** Messages between the page, its worker and the service worker. */

import type { Candidate, Corners } from "../vision/board.ts";
import type { Point } from "../vision/image.ts";
import type { Reading } from "../vision/read.ts";

export interface Request {
  id: number;
  /** A new image; without it the last one is used again. */
  image?: ImageData;
  near?: Point;
  corners?: Corners;
  /** The direction chosen by the user. */
  view?: boolean;
}

export interface Reply {
  id: number;
  boards: Candidate[];
  corners: Corners | null;
  reading: Reading | null;
  error?: string;
}

/** A diagram picked on a web page, passed on through session storage. */
export interface Shot {
  image: string;
  /** Left, top, width and height of the chosen part of the image. */
  crop?: [number, number, number, number];
  /** Middle of the picked element in image pixels. */
  near: Point | null;
  /** Text that belongs to the element. */
  about: string;
}

/** Starts the key of each shot, so that shots from several tabs keep apart. */
export const SHOT = "shot-";
/** Opens the page when a shot could not be taken or handed over. */
export const LOST = "lost";
export type Picked = { type: "picked"; shot: Shot } | { type: "photograph" };

/**
 * Names of the files that the page loads later, set by the build.
 *
 * On the web they carry a hash of their content, so that a page left open
 * during an update never mixes old and new ones.
 */
declare const FILES: { worker: string; loader: string; runtime: string; model: string };
export const files = FILES;
