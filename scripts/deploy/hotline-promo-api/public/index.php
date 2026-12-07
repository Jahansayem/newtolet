<?php
// Promo call API. Served by nginx at https://hotline.newtolet.com/promo-api/
declare(strict_types=1);

require __DIR__ . '/../lib/db.php';

function respond(int $code, array $body): void
{
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($body, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE), "\n";
    exit;
}

function call_view(array $r): array
{
    return [
        'call_id' => $r['call_id'],
        'phone' => $r['phone'],
        'message' => $r['message'],
        'ref' => $r['ref'],
        'status' => $r['status'],
        'result' => $r['result'],
        'attempts' => (int) $r['attempts'],
        'hangup_cause' => $r['hangup_cause'],
        'created_at' => iso((int) $r['created_at']),
        'next_attempt_at' => $r['status'] === 'queued' ? iso((int) $r['next_attempt_at']) : null,
        'started_at' => iso($r['started_at'] === null ? null : (int) $r['started_at']),
        'ended_at' => iso($r['ended_at'] === null ? null : (int) $r['ended_at']),
    ];
}

function json_body(): array
{
    $data = json_decode(file_get_contents('php://input') ?: '', true);
    if (!is_array($data)) {
        respond(400, ['error' => 'invalid_json']);
    }
    return $data;
}

function phones_from(array $data, int $max): array
{
    $phones = $data['phones'] ?? (isset($data['phone']) ? [$data['phone']] : null);
    if (!is_array($phones) || !$phones) {
        respond(400, ['error' => 'phone_required', 'detail' => 'send "phone" or "phones"']);
    }
    if (count($phones) > $max) {
        respond(400, ['error' => 'too_many_phones', 'max' => $max]);
    }
    return array_values($phones);
}

try {
    $cfg = promo_config();

    $auth = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    $token = stripos($auth, 'Bearer ') === 0 ? trim(substr($auth, 7)) : '';
    if ($token === '' || !hash_equals($cfg['api_key'], $token)) {
        header('WWW-Authenticate: Bearer');
        respond(401, ['error' => 'unauthorized']);
    }

    $db = promo_db();
    $now = time();

    $bucket = date('YmdHi', $now);
    $db->prepare('INSERT INTO rate (bucket, n) VALUES (?, 1) ON CONFLICT(bucket) DO UPDATE SET n = n + 1')
        ->execute([$bucket]);
    $st = $db->prepare('SELECT n FROM rate WHERE bucket = ?');
    $st->execute([$bucket]);
    if ((int) $st->fetchColumn() > $cfg['requests_per_minute']) {
        header('Retry-After: 60');
        respond(429, ['error' => 'rate_limited']);
    }
    if (random_int(1, 50) === 1) {
        $db->prepare('DELETE FROM rate WHERE bucket < ?')->execute([date('YmdHi', $now - 3600)]);
    }

    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    $path = (string) parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
    $path = trim(preg_replace('#^/promo-api#', '', $path), '/');
    $seg = $path === '' ? [] : explode('/', $path);
    $route = $method . ' ' . ($seg[0] ?? '') . (isset($seg[1]) ? '/*' : '');
    if (count($seg) > 2) {
        respond(404, ['error' => 'not_found']);
    }

    switch ($route) {
        case 'GET openapi.json':
            header('Content-Type: application/json; charset=utf-8');
            readfile(__DIR__ . '/openapi.json');
            exit;

        case 'GET health':
            $counts = [];
            foreach ($db->query('SELECT status, COUNT(*) c FROM calls GROUP BY status') as $r) {
                $counts[$r['status']] = (int) $r['c'];
            }
            $hb = $db->query("SELECT value FROM meta WHERE key='worker_heartbeat'")->fetchColumn();
            $gateway = 'unknown';
            try {
                $out = fs_api('sofia status gateway ' . $cfg['gateway'], 5);
                $gateway = preg_match('/^State\s+(\S+)/m', $out, $m) ? $m[1] : 'unknown';
            } catch (Throwable $e) {
                $gateway = 'phone_system_unreachable';
            }
            $h = (int) date('G', $now);
            respond(200, [
                'ok' => true,
                'time' => iso($now),
                'worker_alive' => $hb !== false && $now - (int) $hb < 120,
                'worker_last_seen' => $hb === false ? null : iso((int) $hb),
                'gateway_state' => $gateway,
                'calling_now' => $h >= $cfg['call_window_start_hour'] && $h < $cfg['call_window_end_hour'],
                'call_window' => sprintf('%02d:00-%02d:00 Asia/Dhaka', $cfg['call_window_start_hour'], $cfg['call_window_end_hour']),
                'calls' => $counts,
            ]);

        case 'POST calls':
            $data = json_body();
            $phones = phones_from($data, $cfg['max_phones_per_request']);
            $message = $data['message'] ?? $cfg['default_message'];
            if (!is_string($message) || !preg_match('/^[a-z0-9_]{1,40}$/', $message) || !is_file(promo_message_file($message))) {
                respond(400, ['error' => 'unknown_message', 'detail' => 'no recording named promo_<message>.wav']);
            }
            $ref = $data['ref'] ?? null;
            if ($ref !== null && (!is_scalar($ref) || strlen((string) $ref) > 200)) {
                respond(400, ['error' => 'invalid_ref']);
            }
            $ref = $ref === null ? null : (string) $ref;

            $db->exec('BEGIN IMMEDIATE');
            $st = $db->prepare('SELECT COUNT(*) FROM calls WHERE created_at >= ?');
            $st->execute([strtotime('today', $now)]);
            $today = (int) $st->fetchColumn();
            $isDnc = $db->prepare('SELECT 1 FROM dnc WHERE phone = ?');
            $recent = $db->prepare("SELECT 1 FROM calls WHERE phone = ? AND created_at >= ? AND status != 'skipped' LIMIT 1");
            $ins = $db->prepare("INSERT INTO calls (call_id, phone, message, ref, status, created_at, next_attempt_at, updated_at)
                                 VALUES (?,?,?,?, 'queued', ?,?,?)");
            $results = [];
            $accepted = 0;
            foreach ($phones as $raw) {
                $phone = normalize_phone($raw);
                $shown = is_scalar($raw) ? (string) $raw : null;
                if ($phone === null) {
                    $results[] = ['phone' => $shown, 'error' => 'invalid_number'];
                    continue;
                }
                $isDnc->execute([$phone]);
                if ($isDnc->fetchColumn()) {
                    $results[] = ['phone' => $phone, 'error' => 'do_not_call'];
                    continue;
                }
                $recent->execute([$phone, $now - $cfg['recall_block_days'] * 86400]);
                if ($recent->fetchColumn()) {
                    $results[] = ['phone' => $phone, 'error' => 'called_recently'];
                    continue;
                }
                if ($today + $accepted >= $cfg['daily_call_cap']) {
                    $results[] = ['phone' => $phone, 'error' => 'daily_cap_reached'];
                    continue;
                }
                $id = bin2hex(random_bytes(8));
                $ins->execute([$id, $phone, $message, $ref, $now, $now, $now]);
                $accepted++;
                $results[] = ['phone' => $phone, 'call_id' => $id, 'status' => 'queued'];
            }
            $db->exec('COMMIT');
            respond($accepted > 0 ? 202 : 422, [
                'accepted' => $accepted,
                'rejected' => count($results) - $accepted,
                'results' => $results,
            ]);

        case 'GET calls/*':
            $st = $db->prepare('SELECT * FROM calls WHERE call_id = ?');
            $st->execute([$seg[1]]);
            $row = $st->fetch();
            if (!$row) {
                respond(404, ['error' => 'not_found']);
            }
            respond(200, call_view($row));

        case 'GET calls':
            $since = $_GET['since'] ?? null;
            $sinceTs = 0;
            if ($since !== null && $since !== '') {
                $sinceTs = ctype_digit((string) $since) ? (int) $since : strtotime((string) $since);
                if ($sinceTs === false) {
                    respond(400, ['error' => 'invalid_since']);
                }
            }
            $limit = max(1, min(500, (int) ($_GET['limit'] ?? 100)));
            $st = $db->prepare('SELECT * FROM calls WHERE updated_at >= ? ORDER BY updated_at DESC, id DESC LIMIT ?');
            $st->execute([$sinceTs, $limit]);
            respond(200, ['calls' => array_map('call_view', $st->fetchAll())]);

        case 'GET dnc':
            $rows = $db->query('SELECT phone, source, created_at FROM dnc ORDER BY created_at DESC')->fetchAll();
            respond(200, ['dnc' => array_map(fn($r) => [
                'phone' => $r['phone'], 'source' => $r['source'], 'added_at' => iso((int) $r['created_at']),
            ], $rows)]);

        case 'POST dnc':
            $data = json_body();
            $phones = phones_from($data, $cfg['max_phones_per_request']);
            $added = [];
            $invalid = [];
            foreach ($phones as $raw) {
                $phone = normalize_phone($raw);
                if ($phone === null) {
                    $invalid[] = is_scalar($raw) ? (string) $raw : null;
                    continue;
                }
                dnc_add($db, $phone, 'api');
                $added[] = $phone;
            }
            respond(200, ['added' => $added, 'invalid' => $invalid]);

        case 'DELETE dnc/*':
            $phone = normalize_phone($seg[1]);
            if ($phone === null) {
                respond(400, ['error' => 'invalid_number']);
            }
            $st = $db->prepare('DELETE FROM dnc WHERE phone = ?');
            $st->execute([$phone]);
            respond(200, ['removed' => $st->rowCount() > 0, 'phone' => $phone]);

        default:
            respond(404, ['error' => 'not_found']);
    }
} catch (Throwable $e) {
    error_log('promo-api: ' . $e->getMessage());
    respond(500, ['error' => 'server_error']);
}
