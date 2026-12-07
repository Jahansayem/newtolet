<?php
// Shared helpers for the promo call API and its dialer worker.
declare(strict_types=1);

date_default_timezone_set('Asia/Dhaka');

function promo_config(): array
{
    static $cfg = null;
    if ($cfg === null) {
        $cfg = require __DIR__ . '/../config.php';
    }
    return $cfg;
}

function promo_db(): PDO
{
    static $db = null;
    if ($db !== null) {
        return $db;
    }
    $dir = __DIR__ . '/../data';
    if (!is_dir("$dir/results")) {
        mkdir("$dir/results", 0750, true);
    }
    $db = new PDO("sqlite:$dir/promo.sqlite", null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    ]);
    $db->exec('PRAGMA journal_mode=WAL');
    $db->exec('PRAGMA busy_timeout=5000');
    $db->exec('CREATE TABLE IF NOT EXISTS calls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        call_id TEXT NOT NULL UNIQUE,
        phone TEXT NOT NULL,
        message TEXT NOT NULL,
        ref TEXT,
        status TEXT NOT NULL,
        result TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        hangup_cause TEXT,
        uuid TEXT,
        created_at INTEGER NOT NULL,
        next_attempt_at INTEGER NOT NULL,
        started_at INTEGER,
        ended_at INTEGER,
        updated_at INTEGER NOT NULL
    )');
    $db->exec('CREATE INDEX IF NOT EXISTS calls_phone ON calls (phone, created_at)');
    $db->exec('CREATE INDEX IF NOT EXISTS calls_queue ON calls (status, next_attempt_at)');
    $db->exec('CREATE INDEX IF NOT EXISTS calls_updated ON calls (updated_at)');
    $db->exec('CREATE TABLE IF NOT EXISTS dnc (
        phone TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        created_at INTEGER NOT NULL
    )');
    $db->exec('CREATE TABLE IF NOT EXISTS rate (bucket TEXT PRIMARY KEY, n INTEGER NOT NULL)');
    $db->exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    return $db;
}

/** Returns a Bangladesh mobile number as 01XXXXXXXXX, or null if it is anything else. */
function normalize_phone($raw): ?string
{
    if (!is_string($raw) && !is_int($raw)) {
        return null;
    }
    $n = preg_replace('/[\s\-().]/', '', (string) $raw);
    $n = preg_replace('/^(\+?880|00880)/', '0', $n);
    return preg_match('/^01[3-9][0-9]{8}$/', $n) ? $n : null;
}

function iso(?int $ts): ?string
{
    return $ts === null ? null : date('c', $ts);
}

function promo_message_file(string $message): string
{
    return promo_config()['recordings_dir'] . '/promo_' . $message . '.wav';
}

function promo_result_file(string $call_id): string
{
    return __DIR__ . '/../data/results/' . $call_id . '.txt';
}

function dnc_add(PDO $db, string $phone, string $source): void
{
    $now = time();
    $db->prepare('INSERT OR IGNORE INTO dnc (phone, source, created_at) VALUES (?,?,?)')
        ->execute([$phone, $source, $now]);
    $db->prepare("UPDATE calls SET status='skipped', hangup_cause='do_not_call', updated_at=?
                  WHERE phone=? AND status='queued'")->execute([$now, $phone]);
}

/** Runs one FreeSWITCH API command over the local event socket and returns its text output. */
function fs_api(string $cmd, int $timeout = 30): string
{
    $conf = @file_get_contents('/etc/freeswitch/autoload_configs/event_socket.conf.xml');
    if (!$conf || !preg_match('/name="password"\s+value="([^"]+)"/', $conf, $m)) {
        throw new RuntimeException('event socket password not readable');
    }
    $s = @fsockopen('127.0.0.1', 8021, $errno, $errstr, 5);
    if (!$s) {
        throw new RuntimeException("event socket: $errstr");
    }
    stream_set_timeout($s, $timeout);
    try {
        fs_read($s);
        fwrite($s, "auth {$m[1]}\n\n");
        $r = fs_read($s);
        if (strpos($r['headers']['Reply-Text'] ?? '', '+OK') !== 0) {
            throw new RuntimeException('event socket auth failed');
        }
        fwrite($s, 'api ' . str_replace(["\r", "\n"], ' ', $cmd) . "\n\n");
        $r = fs_read($s);
        return $r['body'];
    } finally {
        fclose($s);
    }
}

function fs_read($s): array
{
    $headers = [];
    while (true) {
        $line = fgets($s);
        if ($line === false) {
            throw new RuntimeException('event socket closed or timed out');
        }
        $line = rtrim($line, "\r\n");
        if ($line === '') {
            if ($headers) {
                break;
            }
            continue;
        }
        [$k, $v] = array_pad(explode(': ', $line, 2), 2, '');
        $headers[$k] = $v;
    }
    $body = '';
    $len = (int) ($headers['Content-Length'] ?? 0);
    while (strlen($body) < $len) {
        $chunk = fread($s, $len - strlen($body));
        if ($chunk === false || $chunk === '') {
            throw new RuntimeException('event socket closed or timed out');
        }
        $body .= $chunk;
    }
    return ['headers' => $headers, 'body' => $body];
}
