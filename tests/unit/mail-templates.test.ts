import { expect, test } from 'vitest'
import {
  renderRegisterCodeEmail,
  renderResetPasswordEmail,
  renderSmtpTestEmail,
} from '../../server/mail-templates'

test('邮件 HTML 模板使用 B2 Linear 配色与内联 CID 图标（无顶条/无 eyebrow/转义安全）', () => {
  const reg = renderRegisterCodeEmail({
    code: '482910',
    email: 'alice+<b>@example.org',
    brandName: 'RouterAPI <Test>',
  })
  expect(reg.subject).toContain('注册邮箱验证码')
  expect(reg.text).toContain('482910')
  expect(reg.html).toContain('#f7f7fa')
  expect(reg.html).toContain('#f2f3fc')
  expect(reg.html).toContain('#101011')
  expect(reg.html).toContain('cid:ra-logo')
  expect(reg.html).toContain('cid:ra-mail')
  expect(reg.attachments.map((a) => a.cid)).toEqual(['ra-logo', 'ra-mail'])
  expect(reg.html).not.toContain('height:3px')
  expect(reg.html).not.toContain('Email Verification')
  expect(reg.html).not.toContain('>workspace<')
  expect(reg.html).not.toContain('<b>')
  expect(reg.html).toContain('&lt;b&gt;')
  expect(reg.html).not.toContain('<Test>')

  const reset = renderResetPasswordEmail({
    code: '905123',
    email: 'alice@example.org',
    brandName: 'RouterAPI',
  })
  expect(reset.subject).toContain('密码重置验证码')
  expect(reset.text).toContain('905123')
  expect(reset.html).toContain('#995308')
  expect(reset.html).toContain('cid:ra-shield')
  expect(reset.attachments.map((a) => a.cid)).toEqual(['ra-logo', 'ra-shield'])
  expect(reset.html).not.toContain('Security Notice')

  const diag = renderSmtpTestEmail({
    recipient: 'admin@example.org',
    host: 'smtp.example.com',
    port: 994,
    encryption: 'ssl',
    sentAt: '2026-12-26 10:50:00',
  })
  expect(diag.subject).toContain('SMTP 发信配置测试')
  expect(diag.html).toContain('#02755c')
  expect(diag.html).toContain('cid:ra-check')
  expect(diag.attachments.map((a) => a.cid)).toEqual(['ra-logo', 'ra-check'])
  expect(diag.html).not.toContain('SMTP Diagnostics')
  expect(diag.html).toContain('smtp.example.com:994')
  expect(diag.html).toContain('SSL')
})
