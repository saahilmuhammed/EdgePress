import { DurableObject } from 'cloudflare:workers';
import { PHP, loadPHPRuntime } from '@php-wasm/universal';
import * as loader from '../node_modules/@php-wasm/web-8-3/jspi/php_8_3.js';
import wasm from '../node_modules/@php-wasm/web-8-3/jspi/8_3_33/php_8_3.wasm';

export class PhpRuntime extends DurableObject {
  php; // one warm PHP per object

  async boot() {
    const id = await loadPHPRuntime(loader, {
      // Workers cannot compile wasm at runtime, so hand over the prebuilt module.
      instantiateWasm(imports, done) {
        WebAssembly.instantiate(wasm, imports).then((instance) => done(instance, wasm));
        return {};
      },
    });
    return new PHP(id);
  }

  async fetch() {
    this.php ??= this.boot().catch((e) => { this.php = undefined; throw e; });
    const php = await this.php;
    const out = await php.run({ code: '<?php echo "PHP ", PHP_VERSION, " | mysqli: ", extension_loaded("mysqli") ? "yes" : "no";' });
    return new Response(out.text);
  }
}

export default {
  fetch: (request, env) => env.PHP.get(env.PHP.idFromName('site')).fetch(request),
};
