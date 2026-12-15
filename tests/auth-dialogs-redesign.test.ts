import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('LogoutConfirmModal is compact, centered, clutter-free, and preserves active-transfer protection', () => {
  const src = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/LogoutConfirmModal.tsx'),
    'utf8'
  );

  // Required elements: small logout icon, "Log out of SiteDrop?", Cancel, Red Log Out side by side
  assert.match(src, /<LogOut\b/);
  assert.match(src, /Log out of SiteDrop\?/);
  assert.match(src, />\s*Cancel\s*</);
  assert.match(src, />\s*Log Out\s*</);
  assert.match(src, /bg-red-600/);
  assert.match(src, /grid-cols-2/);
  assert.match(src, /rounded-\[16px\]/);
  assert.match(src, /text-\[18px\] font-semibold/);

  // Short active-transfer warning only when transfers are active
  assert.match(src, /hasActiveTransfers &&/);
  assert.match(src, /Transfers are currently active/);

  // Removed clutter: no duplicate Log Out heading, no accountEmail rendering, no cache/cloud paragraphs, no X close button, no backdrop blur
  assert.equal(src.includes('Local session caches'), false);
  assert.equal(src.includes('cloud messages and files'), false);
  assert.equal(src.includes('Signed in as'), false);
  assert.equal(src.includes('{accountEmail}'), false);
  assert.equal(src.includes('Cancel log out'), false);
  assert.equal(src.includes('backdrop-blur'), false);
});

test('ForgotPasswordModal enforces minimal pre-submit and post-submit states with 60s countdown and Edit email', () => {
  const src = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/ForgotPasswordModal.tsx'),
    'utf8'
  );

  // Pre-submit: key icon, Reset Password heading, Email address placeholder, Send Reset Link button, close icon
  assert.match(src, /<KeyRound\b/);
  assert.match(src, /Reset Password/);
  assert.match(src, /placeholder="Email address"/);
  assert.match(src, /Send Reset Link/);
  assert.match(src, /<X\b/);

  // Post-submit: hides form (!submitted ? ... : ...), green checkmark, generic inbox message, countdown, Edit email, Back to Sign In
  assert.match(src, /\{!submitted \? \(/);
  assert.match(src, /<Check\b/);
  assert.match(src, /Check your inbox or spam folder\./);
  assert.match(src, /Resend in \{cooldownSec\}s/);
  assert.match(src, /PASSWORD_RESET_RESEND_SECONDS/);
  assert.match(src, />\s*Edit email\s*</);
  assert.match(src, />\s*Back to Sign In\s*</);

  // Removed clutter: no instructional paragraphs, no Registered Email heading, no ErrorBanner card inside dialog, no backdrop blur
  assert.equal(src.includes('Enter your SiteDrop email'), false);
  assert.equal(src.includes('Registered Email'), false);
  assert.equal(src.includes('ErrorBanner'), false);
  assert.equal(src.includes('backdrop-blur'), false);
});

test('Account Settings modals prevent overlapping dialogs and double dimming when opening LogoutConfirmModal', () => {
  const profileSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/ProfileModal.tsx'),
    'utf8'
  );
  const desktopAccountSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/DesktopAccountSettingsModal.tsx'),
    'utf8'
  );
  const desktopMessengerSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/DesktopMessengerView.tsx'),
    'utf8'
  );

  // Mobile ProfileModal hides its own backdrop/card when LogoutConfirmModal or AvatarCropModal is open
  assert.match(profileSrc, /const childModalOpen = logoutConfirmOpen \|\| cropImageSrc !== null;/);
  assert.match(profileSrc, /\{!childModalOpen && \(/);

  // DesktopAccountSettingsModal suppresses lingering exit backdrop when another modal takes over
  assert.match(desktopAccountSrc, /if \(!mounted \|\| \(suppressed && !open\)\) return null;/);
  assert.match(desktopMessengerSrc, /suppressed=\{logoutConfirmOpen \|\| userManagementOpen\}/);
});
