import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';
import { harness, DeliveryApiError } from './helpers/flow-harness.mjs';
const ts = createRequire(import.meta.url)('typescript');

function apiHarness(status = 200, apiBaseUrl) {
  const calls = [], compiled = { exports: {} };
  vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/app/delivery-api.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, {
    module: compiled, exports: compiled.exports, Error,
    process: { env: { NEXT_PUBLIC_API_BASE_URL: apiBaseUrl } },
    fetch: async (...args) => { calls.push(args); return { ok: status < 400, status, json: async () => status < 400 ? { referenceCode: 'INC-TEST' } : { message: 'Rejected session' } }; },
  });
  return { api: compiled.exports, calls };
}
test('guest incident API uses the configured Pages backend', async () => {
  const h = apiHarness(200, 'https://api.example.test/api/');
  await h.api.reportGuestIncident({ lockerCode: 'LKR-A' });
  assert.equal(h.calls[0][0], 'https://api.example.test/api/incidents/guest');
});

for (const [id, token] of [['deliveryRequestId', 'delivery-A'], ['returnRequestId', 'pickup-B'], [null, undefined]]) {
  test(`actual guest incident API sends ${id ?? 'anonymous'} identity and header`, async () => {
    const h = apiHarness();
    const body = { lockerCode: 'LKR-A', type: 'Other', description: 'Synthetic test', ...(id ? { [id]: 'request-A' } : {}) };
    await h.api.reportGuestIncident(body, token);
    const [url, init] = h.calls[0];
    assert.equal(url, '/backend/incidents/guest');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers['X-Guest-Session-Token'], token);
    assert.deepEqual(JSON.parse(init.body), body);
    assert.equal(init.body.includes(token ?? 'guestSessionToken'), false);
  });
}
for (const status of [400, 401, 410, 429, 500]) {
  test(`actual API propagates ${status} once without anonymous retry`, async () => {
    const h = apiHarness(status);
    await assert.rejects(h.api.reportGuestIncident({ lockerCode: 'LKR-A', deliveryRequestId: 'request-A' }, 'invalid-token'), error => error.status === status);
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0][1].headers['X-Guest-Session-Token'], 'invalid-token');
  });
}
async function flow(search = '?locker=LKR-A') {
  const h = harness(true, { search }); h.debounce(); await h.flush(); return h;
}
async function report(h, welcome = false) {
  if (welcome) h.find('WelcomeScreen')[0].props.onReport();
  else h.button('Báo sự cố tại tủ').props.onPress();
  await h.flush();
  h.find('RadioGroup')[0].props.onChange('Other');
  h.find('TextField')[0].props.onChange('Ngăn tủ không mở sau khi xác nhận.');
  await h.flush();
  return () => h.find('Form')[0].props.onSubmit({ preventDefault() {} });
}
test('welcome report does not link a restored delivery session; duplicate submit is synchronous', async () => {
  const h = await flow(), submit = await report(h, true);
  submit(); submit();
  assert.equal(h.incidents.length, 1);
  const [body, token] = h.incidents[0].request;
  assert.equal(token, undefined);
  assert.equal(body.deliveryRequestId, undefined); assert.equal(body.returnRequestId, undefined);
  h.incidents[0].response.resolve({ referenceCode: 'INC-TEST' }); await h.flush();
  assert.equal(h.find('StatusScreen').some(node => node.props.title === 'Đã gửi báo cáo sự cố'), true);
  h.unmount();
});
test('delivery report sends the captured delivery id and token', async () => {
  const h = await flow('?locker=LKR-A&preview=compartment'), submit = await report(h);
  submit();
  const [body, token] = h.incidents[0].request;
  assert.equal(token, 'token-A'); assert.equal(body.deliveryRequestId, 'session-A'); assert.equal(body.returnRequestId, undefined);
  h.unmount();
});
test('pickup report chooses pickup identity even with a restored delivery session', async () => {
  const h = await flow();
  h.find('WelcomeScreen')[0].props.onReceive(); await h.flush();
  h.find('InputOTP')[0].props.onChange('123456'); await h.flush();
  h.find('Form')[0].props.onSubmit({ preventDefault() {} }); await h.flush();
  h.button('Mở ngăn').props.onPress(); await h.flush();
  const submit = await report(h); submit();
  const [body, token] = h.incidents[0].request;
  assert.equal(token, 'pickup-B'); assert.equal(body.returnRequestId, 'return-B'); assert.equal(body.deliveryRequestId, undefined);
  h.unmount();
});
test('returning from pickup to delivery never links the leftover pickup session', async () => {
  const h = await flow();
  h.find('WelcomeScreen')[0].props.onReceive(); await h.flush();
  h.find('InputOTP')[0].props.onChange('123456'); await h.flush();
  h.find('Form')[0].props.onSubmit({ preventDefault() {} }); await h.flush();
  h.find('AppHeader')[0].props.goBack(); await h.flush();
  h.find('AppHeader')[0].props.goBack(); await h.flush();
  await h.find('input')[0].props.onChange({ target: { files: [{ name: 'waybill.jpg' }], value: '' } }); await h.flush();
  h.debounce(); h.calls.at(-1).response.resolve({ fullName: 'Synthetic resident' }); await h.flush();
  h.button('Gửi yêu cầu').props.onPress(); h.submits[0].response.resolve({}); await h.flush();
  const submit = await report(h); submit();
  const [body, token] = h.incidents[0].request;
  assert.equal(token, 'token-A'); assert.equal(body.deliveryRequestId, 'session-A'); assert.equal(body.returnRequestId, undefined);
  h.unmount();
});
for (const status of [401, 410]) {
  test(`expired session ${status} stays on error and requires explicit reset before anonymous report`, async () => {
    const h = await flow('?locker=LKR-A&preview=compartment'), submit = await report(h);
    submit(); h.incidents[0].response.reject(new DeliveryApiError('Expired', status)); await h.flush();
    assert.equal(h.incidents.length, 1);
    assert.equal(h.find('StatusScreen').some(node => node.props.title === 'Đã gửi báo cáo sự cố'), false);
    assert.equal(h.find('ApiErrorCard').some(node => node.props.message.includes('Phiên giao hoặc lấy hàng đã hết hiệu lực')), true);
    h.button('Về trang đầu để báo sự cố tại tủ').props.onPress(); await h.flush();
    const again = await report(h, true); again();
    assert.equal(h.incidents.length, 2);
    const [body, token] = h.incidents[1].request;
    assert.equal(token, undefined); assert.equal(body.deliveryRequestId, undefined); assert.equal(body.returnRequestId, undefined);
    h.unmount();
  });
}

test('getGuestIncidentStatus queries public guest lookup endpoint with reference code, locker, and lookup token header', async () => {
  const h = apiHarness(200, 'https://api.example.test/api/');
  await h.api.getGuestIncidentStatus('inc-1234abcd', 'LK-01', 'TOKEN-1234', 'SESSION-5678');
  assert.equal(h.calls[0][0], 'https://api.example.test/api/incidents/guest/INC-1234ABCD?lockerCode=LK-01');
  assert.equal(h.calls[0][1].headers['X-Incident-Lookup-Token'], 'TOKEN-1234');
  assert.equal(h.calls[0][1].headers['X-Guest-Session-Token'], 'SESSION-5678');
});

test('tapping Gửi hàng navigates to parcel photo guide without auto-opening camera', async () => {
  const h = await flow();
  h.find('WelcomeScreen')[0].props.onSend();
  await h.flush();
  assert.equal(Boolean(h.button('Chụp ảnh kiện hàng')), true);
  assert.equal(Boolean(h.button('Chọn ảnh từ thư viện')), true);
  h.unmount();
});

test('guest incident lookup requires lookup token or session and renders operator en-route banner', async () => {
  const h = await flow();
  h.find('WelcomeScreen')[0].props.onLookup();
  await h.flush();
  const fields = h.find('TextField');
  fields[0].props.onChange('INC-TEST1234');
  fields[1].props.onChange('LOOKUP-TOKEN-128BIT');
  await h.flush();
  await h.find('Form')[0].props.onSubmit({ preventDefault() {} });
  await h.flush();
  assert.equal(h.find('p').some(node => String(node.props.children).includes('Nhân viên đang đến tủ')), true);
  h.unmount();
});

test('guest incident lookup blocks submit without lookup token when no active session', async () => {
  const h = await flow();
  h.find('WelcomeScreen')[0].props.onLookup();
  await h.flush();
  const fields = h.find('TextField');
  fields[0].props.onChange('INC-TEST1234');
  await h.flush();
  await h.find('Form')[0].props.onSubmit({ preventDefault() {} });
  await h.flush();
  assert.equal(h.find('ApiErrorCard').some(node => String(node.props.message).includes('mã tra cứu')), true);
  h.unmount();
});

test('guest incident lookup can be opened independently without a locker QR', async () => {
  const h = await flow('?screen=incident-lookup');
  const fields = h.find('TextField');
  fields[0].props.onChange('INC-TEST1234');
  fields[1].props.onChange('LOOKUP-TOKEN-128BIT');
  await h.flush();
  await h.find('Form')[0].props.onSubmit({ preventDefault() {} });
  await h.flush();
  assert.equal(h.find('p').some(node => String(node.props.children).includes('Nhân viên đang đến tủ')), true);
  h.unmount();
});

test('guest incident lookup renders queued, en-route without ETA, and on-site banners and refreshes actively', async () => {
  const payloads = [
    {
      id: 'inc-1',
      referenceCode: 'INC-REFRESH1',
      type: 'Compartment',
      category: 'CannotOpenCompartment',
      status: 1,
      workflowStage: 3,
      title: 'Ngăn A01 kẹt',
      lockerCode: 'LKR-A',
      lockerAddress: 'Sảnh A',
      compartmentCode: 'A01',
      resolutionSummary: null,
      createdAt: '2026-11-28T09:00:00Z',
      updatedAt: '2026-11-28T09:02:00Z',
      resolvedAt: null,
      activeDispatch: { id: 'disp-1', status: 0, operatorUserId: null, operatorName: null, estimatedMinutes: null, estimatedArrivalAt: null, departedAt: null, arrivedAt: null, affectedIncidentCount: 0 },
      timeline: [{ actionType: 'SiteVisitRequested', notes: 'Đã xếp lịch kiểm tra.', createdAt: '2026-11-28T09:02:00Z' }],
    },
    {
      id: 'inc-1',
      referenceCode: 'INC-REFRESH1',
      type: 'Compartment',
      category: 'CannotOpenCompartment',
      status: 1,
      workflowStage: 4,
      title: 'Ngăn A01 kẹt',
      lockerCode: 'LKR-A',
      lockerAddress: 'Sảnh A',
      compartmentCode: 'A01',
      resolutionSummary: null,
      createdAt: '2026-11-28T09:00:00Z',
      updatedAt: '2026-11-28T09:10:00Z',
      resolvedAt: null,
      activeDispatch: { id: 'disp-1', status: 1, operatorUserId: null, operatorName: null, estimatedMinutes: null, estimatedArrivalAt: null, departedAt: '2026-11-28T09:10:00Z', arrivedAt: null, affectedIncidentCount: 0 },
      timeline: [{ actionType: 'OperatorEnRoute', notes: 'Đang di chuyển.', createdAt: '2026-11-28T09:10:00Z' }],
    },
    {
      id: 'inc-1',
      referenceCode: 'INC-REFRESH1',
      type: 'Compartment',
      category: 'CannotOpenCompartment',
      status: 1,
      workflowStage: 5,
      title: 'Ngăn A01 kẹt',
      lockerCode: 'LKR-A',
      lockerAddress: 'Sảnh A',
      compartmentCode: 'A01',
      resolutionSummary: null,
      createdAt: '2026-11-28T09:00:00Z',
      updatedAt: '2026-11-28T09:20:00Z',
      resolvedAt: null,
      activeDispatch: { id: 'disp-1', status: 2, operatorUserId: null, operatorName: null, estimatedMinutes: null, estimatedArrivalAt: null, departedAt: '2026-11-28T09:10:00Z', arrivedAt: '2026-11-28T09:20:00Z', affectedIncidentCount: 0 },
      timeline: [{ actionType: 'OperatorOnSite', notes: 'Đã tới tủ.', createdAt: '2026-11-28T09:20:00Z' }],
    },
  ];
  const lookupCalls = [];
  const h = harness(true, {
    search: '?screen=incident-lookup',
    api: {
      getGuestIncidentStatus: async (...args) => {
        lookupCalls.push(args);
        return payloads[lookupCalls.length - 1];
      },
    },
  });
  h.debounce();
  await h.flush();
  const fields = h.find('TextField');
  fields[0].props.onChange('INC-REFRESH1');
  fields[1].props.onChange('SECRET-TOKEN');
  await h.flush();
  await h.find('Form')[0].props.onSubmit({ preventDefault() {} });
  await h.flush();

  const normalizedText = () => h.text().replace(/\s+/g, ' ');
  assert.equal(normalizedText().includes('Đang chờ nhân viên đến tủ LKR-A'), true);
  assert.equal(normalizedText().includes('Nhân viên đang đến tủ'), false);

  h.button('Làm mới trạng thái').props.onPress();
  await h.flush();
  assert.equal(lookupCalls.length, 2);
  assert.equal(lookupCalls[1][2], 'SECRET-TOKEN');
  assert.equal(normalizedText().includes('Nhân viên đang đến tủ LKR-A'), true);
  assert.equal(normalizedText().includes('Dự kiến lúc'), false);
  assert.equal(normalizedText().includes('Chưa có giờ dự kiến'), true);

  h.button('Làm mới trạng thái').props.onPress();
  await h.flush();
  assert.equal(lookupCalls.length, 3);
  assert.equal(normalizedText().includes('Nhân viên đã có mặt tại tủ LKR-A'), true);
  h.unmount();
});
