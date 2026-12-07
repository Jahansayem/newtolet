<?php
// Copy to config.php (mode 600, owner hotline) and set api_key. deploy.sh does this on the server.
return [
    'api_key' => 'CHANGE_ME',

    // Phone system
    'gateway' => '40436d5d-9188-46d0-9055-5e0431eb4609', // NewTolet trunk
    'caller_id_number' => '09649551551',
    'caller_id_name' => 'NewTolet',
    'domain' => 'furniture.bditzone.com',
    'domain_uuid' => 'e61c021a-1bfb-4b53-941d-5e1b1e42d23a',
    'transfer_extension' => '7100', // where "press 1" sends the customer (NewTolet Main menu)
    'recordings_dir' => '/var/lib/freeswitch/recordings/furniture.bditzone.com',
    'default_message' => 'default',

    // Calling rules (Asia/Dhaka time)
    'call_window_start_hour' => 10,
    'call_window_end_hour' => 20,
    'gap_seconds' => 5,
    'originate_timeout' => 45,
    'max_call_seconds' => 300,
    'max_attempts' => 2,
    'retry_after_seconds' => 1800,
    'recall_block_days' => 7,

    // API limits
    'max_phones_per_request' => 100,
    'requests_per_minute' => 60,
    'daily_call_cap' => 500,
];
