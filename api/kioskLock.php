<?php

require_once '../lib/boot.php';

use Photobooth\Service\KioskLockService;

header('Content-Type: application/json');

$lock = KioskLockService::getInstance();
$action = (string) ($_POST['action'] ?? $_GET['action'] ?? 'status');

if ($action === 'status') {
    echo json_encode($lock->status());
    exit();
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    http_response_code(405);
    echo json_encode(['error' => 'Use POST.']);
    exit();
}

checkCsrfOrFail($_POST);

switch ($action) {
    case 'unlock':
        $result = $lock->unlock((string) ($_POST['password'] ?? ''));
        if ($result !== 'ok') {
            http_response_code($result === 'throttled' ? 429 : ($result === 'inactive' ? 400 : 403));
            echo json_encode(['error' => $result]);
            exit();
        }
        break;
    case 'lock':
        $lock->lock();
        break;
    case 'release':
        if (!$lock->release()) {
            http_response_code(403);
            echo json_encode(['error' => 'locked']);
            exit();
        }
        break;
    default:
        http_response_code(400);
        echo json_encode(['error' => 'Unknown action.']);
        exit();
}

echo json_encode($lock->status());
