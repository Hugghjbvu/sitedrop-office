import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  AUTH_ACTION_GENERIC_RESET_MESSAGE,
  applyVerifyEmailAction,
  buildCleanHistoryUrl,
  confirmResetActionPassword,
  evaluatePasswordStrength,
  executeRecoverEmailAction,
  mapAuthActionError,
  maskEmailAddress,
  parseAuthActionParams,
  requestNewPasswordResetLink,
  resolveSafeReturnUrl,
  stripSensitiveActionParamsFromHistory,
  verifyResetActionCode,
} from '../src/lib/authAction';

test('maskEmailAddress masks standard and short email addresses safely', () => {
  assert.equal(maskEmailAddress('subhan.ali@company.com'), 'su***i@company.com');
  assert.equal(maskEmailAddress('john@site.io'), 'j**n@site.io');
  assert.equal(maskEmailAddress('ab@site.io'), 'a***@site.io');
  assert.equal(maskEmailAddress('a@site.io'), 'a***@site.io');
  assert.equal(maskEmailAddress('invalid-email'), '');
});

test('evaluatePasswordStrength tracks requirements and gates submission on length + match', () => {
  const empty = evaluatePasswordStrength('', '');
  assert.equal(empty.score, 0);
  assert.equal(empty.canSubmit, false);

  const tooShort = evaluatePasswordStrength('Ab1!56', 'Ab1!56');
  assert.equal(tooShort.label, 'Too short');
  assert.equal(tooShort.canSubmit, false);

  const mismatch = evaluatePasswordStrength('StrongPass1!', 'Different1!');
  assert.equal(mismatch.meetsMinimumLength, true);
  assert.equal(mismatch.passwordsMatch, false);
  assert.equal(mismatch.canSubmit, false);

  const strong = evaluatePasswordStrength('SiteDrop#2026!', 'SiteDrop#2026!');
  assert.equal(strong.score, 4);
  assert.equal(strong.label, 'Strong');
  assert.equal(strong.canSubmit, true);
  assert.equal(
    strong.requirements.every((r) => r.met),
    true
  );
});

test('parseAuthActionParams parses supported Firebase modes and strips secrets from history', () => {
  const parsed = parseAuthActionParams(
    '?mode=resetPassword&oobCode=SECRET_OOB_123&apiKey=FAKE_KEY&continueUrl=https%3A%2F%2Fhugghjbvu.github.io%2Fsitedrop-office%2F&lang=en'
  );
  assert.equal(parsed.mode, 'resetPassword');
  assert.equal(parsed.oobCode, 'SECRET_OOB_123');
  assert.equal(parsed.continueUrl, 'https://hugghjbvu.github.io/sitedrop-office/');

  const unknown = parseAuthActionParams('?mode=signIn&oobCode=abc');
  assert.equal(unknown.mode, 'unknown');

  const cleaned = buildCleanHistoryUrl(
    'https://hugghjbvu.github.io/sitedrop-office/auth-action.html?mode=resetPassword&oobCode=SECRET_OOB_123&apiKey=FAKE_KEY&continueUrl=https://evil.test#office'
  );
  assert.equal(cleaned, '/sitedrop-office/auth-action.html');
  assert.equal(cleaned.includes('SECRET_OOB_123'), false);
  assert.equal(cleaned.includes('FAKE_KEY'), false);
  assert.equal(cleaned.includes('#office'), false);

  let replacedUrl: string | URL | null | undefined;
  const didStrip = stripSensitiveActionParamsFromHistory({
    location: {
      href: 'https://hugghjbvu.github.io/sitedrop-office/auth-action.html?mode=verifyEmail&oobCode=TOP_SECRET_CODE',
    },
    history: {
      replaceState: (_data, _unused, url) => {
        replacedUrl = url;
      },
    },
  });
  assert.equal(didStrip, true);
  assert.equal(replacedUrl, '/sitedrop-office/auth-action.html');
});

test('resolveSafeReturnUrl blocks open redirects and strips #office hash', () => {
  const loc = {
    origin: 'https://hugghjbvu.github.io',
    pathname: '/sitedrop-office/auth-action.html',
  };

  // Defaults safely to ./
  assert.equal(resolveSafeReturnUrl(null, loc), './');
  assert.equal(resolveSafeReturnUrl('', loc), './');

  // Rejects malicious / external URLs
  assert.equal(resolveSafeReturnUrl('https://evil.example/phish', loc), './');
  assert.equal(resolveSafeReturnUrl('//evil.example/phish', loc), './');
  assert.equal(resolveSafeReturnUrl('javascript:alert(1)', loc), './');
  assert.equal(resolveSafeReturnUrl('data:text/html,<script>alert(1)</script>', loc), './');
  assert.equal(resolveSafeReturnUrl('https://hugghjbvu.github.io/other-repo/', loc), './');
  assert.equal(
    resolveSafeReturnUrl('https://hugghjbvu.github.io/other-repo/', {
      origin: 'http://localhost:3000',
      pathname: '/auth-action.html',
    }),
    './'
  );

  // Strips #office and sensitive params from valid same-origin return URLs
  assert.equal(
    resolveSafeReturnUrl(
      'https://hugghjbvu.github.io/sitedrop-office/?oobCode=LEAK&mode=resetPassword#office',
      loc
    ),
    '/sitedrop-office/'
  );
  assert.equal(
    resolveSafeReturnUrl('https://hugghjbvu.github.io/sitedrop-office/#office/inbox', loc),
    '/sitedrop-office/'
  );

  // Prevents redirecting back into auth-action.html loop
  assert.equal(
    resolveSafeReturnUrl('https://hugghjbvu.github.io/sitedrop-office/auth-action.html', loc),
    './'
  );
});

test('Firebase auth action wrappers handle resetPassword, verifyEmail, recoverEmail, and anti-enumeration resend', async () => {
  const verified = await verifyResetActionCode('CODE_RESET_1', {
    verifyPasswordResetCode: async (code) => {
      assert.equal(code, 'CODE_RESET_1');
      return 'subhan.ali@company.com';
    },
  });
  assert.equal(verified.email, 'subhan.ali@company.com');
  assert.equal(verified.maskedEmail, 'su***i@company.com');

  let confirmedPw = '';
  await confirmResetActionPassword('CODE_RESET_1', 'NewStrong#2026', {
    confirmPasswordReset: async (code, pw) => {
      assert.equal(code, 'CODE_RESET_1');
      confirmedPw = pw;
    },
  });
  assert.equal(confirmedPw, 'NewStrong#2026');

  let appliedVerifyCode = '';
  await applyVerifyEmailAction('CODE_VERIFY_1', {
    applyActionCode: async (code) => {
      appliedVerifyCode = code;
    },
  });
  assert.equal(appliedVerifyCode, 'CODE_VERIFY_1');

  const recovered = await executeRecoverEmailAction('CODE_RECOVER_1', {
    checkActionCode: async (code) => {
      assert.equal(code, 'CODE_RECOVER_1');
      return { data: { email: 'engineer@sitedrop.test' } };
    },
    applyActionCode: async (code) => {
      assert.equal(code, 'CODE_RECOVER_1');
    },
  });
  assert.equal(recovered.restoredEmail, 'engineer@sitedrop.test');
  assert.equal(recovered.maskedEmail, 'en***r@sitedrop.test');

  // Anti-enumeration: auth/user-not-found returns identical generic message
  const resetRes = await requestNewPasswordResetLink('unknown@example.com', {
    sendPasswordResetEmail: async () => {
      throw Object.assign(new Error('not found'), { code: 'auth/user-not-found' });
    },
  });
  assert.equal(resetRes.message, AUTH_ACTION_GENERIC_RESET_MESSAGE);
});

test('mapAuthActionError flags expired/invalid codes cleanly without exposing raw tokens', () => {
  const expired = mapAuthActionError(
    Object.assign(new Error('oobCode=RAW_SECRET_999'), { code: 'auth/expired-action-code' }),
    'verify-link'
  );
  assert.equal(expired.isLinkInvalid, true);
  assert.equal(expired.message.includes('RAW_SECRET_999'), false);

  const weak = mapAuthActionError(
    Object.assign(new Error('weak'), { code: 'auth/weak-password' }),
    'reset-password'
  );
  assert.equal(weak.isLinkInvalid, false);
  assert.match(weak.message, /at least 8 characters/i);
});

test('auth-action.html, email template, vite config, and service worker meet branding and security requirements', () => {
  const root = process.cwd();
  const authHtml = fs.readFileSync(path.join(root, 'auth-action.html'), 'utf8');
  const authPage = fs.readFileSync(
    path.join(root, 'src/components/AuthActionPage.tsx'),
    'utf8'
  );
  const authLib = fs.readFileSync(path.join(root, 'src/lib/authAction.ts'), 'utf8');
  const emailTpl = fs.readFileSync(
    path.join(root, 'firebase-email-templates/password-reset-email.html'),
    'utf8'
  );
  const viteCfg = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8');
  const swJs = fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8');

  // No third-party analytics on auth-action.html
  assert.doesNotMatch(authHtml, /googletagmanager|google-analytics|gtag|analytics\.js|plausible|mixpanel/i);
  assert.match(authHtml, /name="referrer" content="no-referrer"/i);
  assert.match(authHtml, /name="robots" content="noindex, nofollow"/i);

  // Never log or persist oobCode
  assert.doesNotMatch(authPage, /console\.(log|warn|error|info|debug)/);
  assert.doesNotMatch(authLib, /console\.(log|warn|error|info|debug)/);
  assert.doesNotMatch(authPage, /localStorage|sessionStorage/);
  assert.doesNotMatch(authLib, /localStorage|sessionStorage/);

  // No personal Gmail address anywhere in auth action branding or email template
  for (const content of [authHtml, authPage, authLib, emailTpl]) {
    assert.doesNotMatch(content, /shehzadrajri@gmail\.com/i);
    assert.doesNotMatch(content, /@gmail\.com/i);
  }

  // Email template uses %LINK%, inline CSS, original logo, navy & orange palette
  assert.match(emailTpl, /%LINK%/);
  assert.match(emailTpl, /#0F172A/i);
  assert.match(emailTpl, /#EA580C/i);
  assert.match(emailTpl, /https:\/\/hugghjbvu\.github\.io\/sitedrop-office\/icon-192\.png/);
  assert.doesNotMatch(emailTpl, /<script/i);

  // Vite multi-page entry point configured
  assert.match(viteCfg, /auth-action\.html/);
  assert.match(viteCfg, /index\.html/);

  // Service worker strictly bypasses auth-action.html & oobCode URLs
  assert.match(swJs, /auth-action\.html/);
  assert.match(swJs, /oobCode/);
});
