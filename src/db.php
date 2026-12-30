<?php
// WordPress loads this before wpdb. It provides the mysqli functions this PHP build lacks
// and sends every query to JavaScript.
define('MYSQLI_REPORT_OFF', 0);
define('MYSQLI_ASSOC', 1);
define('MYSQLI_NUM', 2);
define('MYSQLI_BOTH', 3);

class mysqli {
    public $errno = 0, $connect_errno = 0, $error = '', $affected_rows = 0, $insert_id = 0;
}

class mysqli_result {
    public $num_rows, $field_count, $pos = 0, $field_pos = 0;
    public function __construct(public array $rows, public array $fields) {
        $this->num_rows = count($rows);
        $this->field_count = count($fields);
    }
}

function mysqli_report($flags) { return true; }
function mysqli_init() { return new mysqli(); }
function mysqli_real_connect($db) { return true; } // JavaScript connects before PHP runs
function mysqli_connect_errno() { return 0; }
function mysqli_connect_error() { return ''; }

function mysqli_query($db, $sql) {
    $reply = json_decode(post_message_to_js($sql), true);
    $db->errno = $reply['errno'] ?? 0;
    $db->error = $reply['error'] ?? '';
    if ($db->errno) return false;
    if (isset($reply['rows'])) return new mysqli_result($reply['rows'], $reply['fields']);
    $db->affected_rows = $reply['affected'];
    $db->insert_id = $reply['insertId'];
    return true;
}

function mysqli_fetch_array($result, $mode = MYSQLI_BOTH) {
    if ($result->pos >= $result->num_rows) return null;
    $row = $result->rows[$result->pos++];
    if ($mode === MYSQLI_NUM) return $row;
    $assoc = array_combine($result->fields, $row);
    return $mode === MYSQLI_ASSOC ? $assoc : $row + $assoc;
}
function mysqli_fetch_assoc($result) { return mysqli_fetch_array($result, MYSQLI_ASSOC); }
function mysqli_fetch_row($result) { return mysqli_fetch_array($result, MYSQLI_NUM); }
function mysqli_fetch_object($result) {
    $row = mysqli_fetch_assoc($result);
    return $row === null ? null : (object) $row;
}
function mysqli_fetch_field($result) {
    if ($result->field_pos >= $result->field_count) return false;
    return (object) ['name' => $result->fields[$result->field_pos++]];
}
function mysqli_num_fields($result) { return $result->field_count; }
function mysqli_num_rows($result) { return $result->num_rows; }
function mysqli_free_result($result) {}
function mysqli_more_results($db) { return false; }
function mysqli_next_result($db) { return false; }

function mysqli_real_escape_string($db, $value) {
    return strtr((string) $value, ["\0" => '\\0', "\n" => '\\n', "\r" => '\\r', "\\" => '\\\\', "'" => "\\'", '"' => '\\"', "\x1a" => '\\Z']);
}
function mysqli_errno($db) { return $db->errno; }
function mysqli_error($db) { return $db->error; }
function mysqli_affected_rows($db) { return $db->affected_rows; }
function mysqli_insert_id($db) { return $db->insert_id; }
function mysqli_select_db($db, $name) { return true; }
function mysqli_set_charset($db, $charset) { return true; }
function mysqli_character_set_name($db) { return 'utf8mb4'; }
function mysqli_get_server_info($db) { return '8.0.11'; }
function mysqli_get_client_info() { return 'mysqlnd 8.3.0'; }
function mysqli_ping($db) { return true; }
function mysqli_close($db) { return true; }

// There is no mail server here, and PHP's attempt to start one crashes the Worker.
// Email sending is not supported yet.
function wp_mail() { return false; }

// PHP has no network, so JavaScript makes the request (WordPress.org only).
add_filter('pre_http_request', function ($pre, $args, $url) {
    $reply = json_decode(post_message_to_js('HTTP ' . json_encode([
        'url' => $url, 'method' => $args['method'], 'body' => $args['body'], 'headers' => ['user-agent' => $args['user-agent']],
        'filename' => $args['stream'] ? $args['filename'] : null,
    ])), true);
    if (isset($reply['error'])) return new WP_Error('http_request_failed', $reply['error']);
    return [
        'headers' => new WpOrg\Requests\Utility\CaseInsensitiveDictionary($reply['headers']),
        'body' => $reply['body'], 'response' => ['code' => $reply['code'], 'message' => ''],
        'cookies' => [], 'filename' => $args['filename'],
    ];
}, 10, 3);

add_action('upgrader_process_complete', fn() => post_message_to_js('CHANGED'), PHP_INT_MAX);

// WordPress itself is updated by deploying EdgePress, not from wp-admin.
add_filter('map_meta_cap', fn($caps, $cap) => $cap === 'update_core' ? ['do_not_allow'] : $caps, 10, 2);

if (EDGEPRESS_DEBUG) {
    foreach (['init', 'admin_init', 'load-plugins.php', 'load-themes.php', 'admin_enqueue_scripts', 'in_admin_header', 'all_admin_notices', 'pre_current_active_plugins', 'in_admin_footer', 'shutdown'] as $hook) {
        add_action($hook, fn() => post_message_to_js("TRACE $hook"), PHP_INT_MIN);
    }
    add_filter('pre_http_request', function ($reply, $args, $url) {
        post_message_to_js("TRACE request to $url");
        return $reply;
    }, 1, 3);
}
