/**
 * Note: When using the Node.JS APIs, the config file
 * doesn't apply. Instead, pass options directly to the APIs.
 *
 * All configuration options: https://remotion.dev/docs/config
 */

import { Config } from "@remotion/cli/config";

Config.setVideoImageFormat("jpeg");
Config.setOverwriteOutput(true);

// public/ contient deux liens symboliques vers data/ et assets/ de la racine.
// staticFile("data/105/timeline.json") et staticFile("assets/scenes/105/s01.png")
// pointent donc sur les fichiers du dépôt, sans copie ni duplication.
