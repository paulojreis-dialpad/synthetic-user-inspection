// Loaded with node --import (bin/sw sets NODE_OPTIONS). Lets the harness find its npm packages in the run-data folder
// when they are not installed next to it, so an installed skill folder stays exactly as the installer wrote it.
import { register } from 'node:module';
register('./deps-hooks.mjs', import.meta.url);
