<?php

namespace Photobooth\Service;

use Photobooth\Enum\FolderEnum;
use Photobooth\Utility\PathUtility;

/**
 * Keeps guests inside the photo booth. While the lock is on, every page that leads away from the booth is held back
 * until the operator unlocks the booth with the password of the login. The unlock ends on its own after a few minutes.
 *
 * The lock only covers what the application controls. Closing the browser or switching programs is a matter for the
 * operating system, see christmas/windows/start.ps1 and the notes in documentation.md.
 */
class KioskLockService
{
    /** Top level folders that lead away from the booth. Pictures are taken and delivered by the api folder. */
    private const GUARDED_AREAS = ['admin', 'login', 'gallery', 'slideshow', 'chroma', 'manual', 'faq', 'welcome'];
    private const UNLOCKED_UNTIL = 'kiosk_unlocked_until';
    private const ATTEMPT_LIMIT = 10;
    private const ATTEMPT_WINDOW_SECONDS = 300;
    private const RELEASE_FILE = 'kiosk-release';

    protected static ?self $instance = null;

    /** @var array<string, mixed> */
    private array $settings;
    private string $passwordHash;

    public function __construct()
    {
        $configuration = ConfigurationService::getInstance()->getConfiguration();
        $this->settings = $configuration['christmasui'];
        $this->passwordHash = (string) $configuration['login']['password'];
    }

    public static function getInstance(): self
    {
        if (self::$instance === null) {
            self::$instance = new self();
        }

        return self::$instance;
    }

    /**
     * Without a password nobody could unlock the booth again, so the lock stays off in that case.
     */
    public function isActive(): bool
    {
        return (bool) $this->settings['kiosk_lock'] && $this->passwordHash !== '';
    }

    public function isUnlocked(): bool
    {
        return ((int) ($_SESSION[self::UNLOCKED_UNTIL] ?? 0)) > time();
    }

    /**
     * @return array{enabled: bool, unlocked: bool, remaining: int, released: bool}
     */
    public function status(): array
    {
        $unlocked = $this->isActive() && $this->isUnlocked();

        return [
            'enabled' => $this->isActive(),
            'unlocked' => $unlocked,
            'remaining' => $unlocked ? (int) $_SESSION[self::UNLOCKED_UNTIL] - time() : 0,
            'released' => is_file($this->releaseFile()),
        ];
    }

    /**
     * Holds back pages that lead away from the booth. A session that was logged in before the lock was switched on loses
     * its login as well, so the admin area cannot be reached through it.
     */
    public function guardRequest(): void
    {
        if (PHP_SAPI === 'cli' || !$this->isActive() || $this->isUnlocked()) {
            return;
        }
        $_SESSION['auth'] = false;
        if (!$this->isGuardedPage()) {
            return;
        }
        if (in_array($_SERVER['REQUEST_METHOD'] ?? 'GET', ['GET', 'HEAD'], true)) {
            header('Location: ' . PathUtility::getPublicPath());
        } else {
            http_response_code(403);
        }
        exit();
    }

    /**
     * @return string ok, invalid, throttled or inactive
     */
    public function unlock(string $password): string
    {
        if (!$this->isActive()) {
            return 'inactive';
        }

        // The counters are shared with the login page, so guessing at either of them counts against both.
        $now = time();
        $ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
        $file = PathUtility::getAbsolutePath('var/run/login_throttle.json');
        $all = is_readable($file) ? json_decode((string) file_get_contents($file), true) : [];
        $all = is_array($all) ? $all : [];
        $attempts = is_array($all[$ip] ?? null) ? $all[$ip] : ['count' => 0, 'window' => $now];
        if ($now - (int) ($attempts['window'] ?? 0) > self::ATTEMPT_WINDOW_SECONDS) {
            $attempts = ['count' => 0, 'window' => $now];
        }
        if ((int) $attempts['count'] >= self::ATTEMPT_LIMIT) {
            return 'throttled';
        }

        $valid = password_verify($password, $this->passwordHash);
        $all[$ip] = $valid ? ['count' => 0, 'window' => $now] : ['count' => (int) $attempts['count'] + 1, 'window' => $attempts['window']];
        @file_put_contents($file, json_encode($all), LOCK_EX);
        if (!$valid) {
            usleep(300000);

            return 'invalid';
        }

        $_SESSION[self::UNLOCKED_UNTIL] = $now + (int) $this->settings['kiosk_unlock_minutes'] * 60;
        // Unlocking and logging in are the same step, so the admin area opens without asking for the password again.
        $_SESSION['auth'] = true;
        @unlink($this->releaseFile());

        return 'ok';
    }

    public function lock(): void
    {
        unset($_SESSION[self::UNLOCKED_UNTIL]);
        $_SESSION['auth'] = false;
        @unlink($this->releaseFile());
    }

    /**
     * Allows the browser to be closed for good. The watchdog of start.ps1 -Lock restarts the browser until this file
     * exists.
     */
    public function release(): bool
    {
        if (!$this->isActive() || !$this->isUnlocked()) {
            return false;
        }

        return file_put_contents($this->releaseFile(), (string) time()) !== false;
    }

    private function releaseFile(): string
    {
        return FolderEnum::DATA->absolute() . DIRECTORY_SEPARATOR . self::RELEASE_FILE;
    }

    private function isGuardedPage(): bool
    {
        $script = realpath((string) ($_SERVER['SCRIPT_FILENAME'] ?? ''));
        $root = realpath(dirname(__DIR__, 2));
        if ($script === false || $root === false || !str_starts_with($script, $root . DIRECTORY_SEPARATOR)) {
            return false;
        }
        $area = explode(DIRECTORY_SEPARATOR, substr($script, strlen($root) + 1))[0];

        return in_array($area, self::GUARDED_AREAS, true);
    }
}
