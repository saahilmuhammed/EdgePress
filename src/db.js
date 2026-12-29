import tls from 'node:tls';
import { createConnection } from 'mysql2/promise';

// Workers reject two options mysql2 sends. Dropping them is safe:
// the runtime verifies the certificate against the host we connect to.
const tlsConnect = tls.connect;
tls.connect = ({ checkServerIdentity, servername, ...options }, onConnect) => tlsConnect(options, onConnect);

// One connection, kept open for as long as the Durable Object lives.
export class Database {
  constructor(databaseUrl) {
    this.url = new URL(databaseUrl);
    this.connection = null;
    this.stats = { queries: 0 };
  }

  async connect() {
    const { hostname, port, username, password, pathname } = this.url;
    const local = hostname === 'localhost' || hostname === '127.0.0.1';
    this.connection = await createConnection({
      host: hostname,
      port: Number(port || 3306),
      user: decodeURIComponent(username),
      password: decodeURIComponent(password),
      database: pathname.slice(1),
      ssl: local ? undefined : {},
      charset: 'utf8mb4',
      disableEval: true, // Workers do not allow eval
      connectTimeout: 10000,
      rowsAsArray: true,
      // WordPress expects every value as a string, as mysqli returns them.
      typeCast: (field) => field.string('utf8'),
    });
    this.session = new Map(); // setup answers that stay true for this connection
    this.lastUsed = Date.now();
    this.connection.on('error', () => { this.connection = null; });
    // TiDB turns ONLY_FULL_GROUP_BY on, which rejects some of WordPress's own queries.
    await this.connection.query("SET SESSION sql_mode = 'NO_ENGINE_SUBSTITUTION'");
    // TiDB needs this for SQL_CALC_FOUND_ROWS. Other servers do not know it.
    await this.connection.query('SET SESSION tidb_enable_noop_functions = 1').catch(() => {});
  }

  // Called once per request. A ping costs a round trip, so only check an idle connection.
  async ready() {
    if (this.connection && Date.now() - this.lastUsed > 30000) {
      await this.connection.ping().catch(() => { this.connection = null; });
    }
    if (!this.connection) await this.connect();
  }

  async query(sql) {
    try {
      if (!this.connection) await this.connect();
      // WordPress repeats this setup on every request. The connection already has it.
      const setup = /^(SET NAMES|SET SESSION sql_mode|SELECT @@SESSION\.sql_mode)/i.test(sql);
      if (setup && this.session.has(sql)) return this.session.get(sql);

      const [result, fields] = await this.connection.query(sql);
      this.lastUsed = Date.now();
      this.stats.queries += 1;

      const reply = Array.isArray(result)
        ? { rows: result, fields: fields.map((f) => f.name) }
        : { affected: result.affectedRows, insertId: result.insertId };
      if (setup) this.session.set(sql, reply);
      return reply;
    } catch (e) {
      if (e.fatal) this.connection = null;
      return { errno: e.errno || 2006, error: e.message };
    }
  }
}
