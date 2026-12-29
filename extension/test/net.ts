/** Runs a model in Node as the extension does. */

import { compile } from "../detector.ts";
import { open } from "../src/vision/net.ts";

export const loadNet = (path: string | URL) => open(compile(path));
