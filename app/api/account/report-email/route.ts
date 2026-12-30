import { NextResponse } from 'next/server';
import { AccessError, accessError, readAccessJson, requireAccount } from '@/lib/access';
import { setReportEmailPreference } from '@/lib/email';
import { sameOriginResponse } from '@/lib/request-security';

export async function PATCH(request: Request) {
  try {
    const originError = sameOriginResponse(request);
    if (originError) return originError;
    const user = await requireAccount(request);
    const input = await readAccessJson(request);
    if (typeof input?.enabled !== 'boolean') {
      throw new AccessError('请选择开启或关闭报告邮件通知。');
    }
    const enabled = await setReportEmailPreference(user.id, input.enabled);
    return NextResponse.json({ enabled });
  } catch (error) {
    return accessError(error);
  }
}
