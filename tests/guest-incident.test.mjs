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
  const otherRadio = h.find('input').find(node => node.props.type === 'radio' && node.props.value === 'Other');
  otherRadio.props.onChange();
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

test('guest incident lookup requires lookup token or session and renders status/next-step on result card with high-contrast button', async () => {
  const h = await flow();
  h.find('WelcomeScreen')[0].props.onLookup();
  await h.flush();
  const normalized = () => h.text().replace(/\s+/g, ' ');
  assert.equal(normalized().includes('INC-...') && normalized().includes('mã tra cứu bảo mật') && normalized().includes('bắt buộc'), true);
  const submitBtn = h.button('Tra cứu trạng thái');
  assert.equal(submitBtn.props.className.includes('bg-[#C43B00]'), true);
  assert.equal(submitBtn.props.className.includes('text-white'), true);

  const fields = h.find('TextField');
  fields[0].props.onChange('INC-TEST1234');
  fields[1].props.onChange('LOOKUP-TOKEN-128BIT');
  await h.flush();
  await h.find('Form')[0].props.onSubmit({ preventDefault() {} });
  await h.flush();
  assert.equal(normalized().includes('Nhân viên đang đến tủ'), true);
  assert.equal(normalized().includes('Nhân viên kiểm tra tại tủ'), true);
  h.unmount();
});

test('guest incident lookup shows inline errors under empty fields and clears stale result on wrong pair', async () => {
  let rejectNext = false;
  const h = await flow();
  // Seed a valid lookup first, then submit empty and wrong-pair inputs
  const hErr = harness(true, {
    search: '?screen=incident-lookup',
    api: {
      getGuestIncidentStatus: async (ref) => {
        if (rejectNext) throw new DeliveryApiError('Not found', 404);
        return {
          id: 'inc-1',
          referenceCode: ref,
          type: 'Compartment',
          category: 'CannotOpenCompartment',
          status: 1,
          workflowStage: 3,
          title: 'Ngăn kẹt',
          lockerCode: 'LKR-A',
          lockerAddress: 'Sảnh A',
          compartmentCode: 'A01',
          resolutionSummary: null,
          createdAt: '2026-11-28T09:00:00Z',
          updatedAt: '2026-11-28T09:02:00Z',
          resolvedAt: null,
          activeDispatch: null,
          timeline: [{ actionType: 'Created', notes: 'Hệ thống đã nhận báo cáo.', createdAt: '2026-11-28T09:00:00Z' }],
        };
      },
    },
  });
  hErr.debounce();
  await hErr.flush();

  // 1. Empty both fields -> inline errors under each TextField
  await hErr.find('Form')[0].props.onSubmit({ preventDefault() {} });
  await hErr.flush();
  const fields = hErr.find('TextField');
  assert.equal(JSON.stringify(fields[0]).includes('Vui lòng nhập mã tham chiếu'), true);
  assert.equal(JSON.stringify(fields[1]).includes('Vui lòng nhập mã tra cứu bảo mật'), true);
  assert.equal(hErr.find('ApiErrorCard').length, 0);

  // 2. Valid lookup renders result card
  fields[0].props.onChange('INC-VALID1');
  fields[1].props.onChange('VALID-TOKEN');
  await hErr.flush();
  await hErr.find('Form')[0].props.onSubmit({ preventDefault() {} });
  await hErr.flush();
  assert.equal(hErr.text().includes('Đã xếp lịch kiểm tra tại tủ'), true);

  // 3. Wrong pair (404) clears previous result card and shows unified message
  rejectNext = true;
  hErr.find('TextField')[1].props.onChange('WRONG-TOKEN');
  await hErr.flush();
  await hErr.find('Form')[0].props.onSubmit({ preventDefault() {} });
  await hErr.flush();
  assert.equal(hErr.text().includes('Đã xếp lịch kiểm tra tại tủ'), false);
  assert.equal(hErr.text().includes('INC-VALID1'), false);
  assert.equal(hErr.find('ApiErrorCard').some(node => String(node.props.message) === 'Kiểm tra lại cả hai mã được cấp khi gửi báo cáo rồi thử lại.'), true);

  h.unmount();
  hErr.unmount();
});

test('guest incident lookup can be opened independently without a locker QR and immediately after submit', async () => {
  const h = await flow('?screen=incident-lookup');
  const fields = h.find('TextField');
  fields[0].props.onChange('INC-TEST1234');
  fields[1].props.onChange('LOOKUP-TOKEN-128BIT');
  await h.flush();
  await h.find('Form')[0].props.onSubmit({ preventDefault() {} });
  await h.flush();
  assert.equal(h.text().includes('Nhân viên đang đến tủ'), true);
  h.unmount();

  // Immediate flow from report submission -> incident-success -> Theo dõi trạng thái sự cố
  const hSubmit = await flow();
  const submit = await report(hSubmit, true);
  submit();
  hSubmit.incidents[0].response.resolve({ referenceCode: 'INC-AUTO99', lookupToken: 'TOK-AUTO99' });
  await hSubmit.flush();
  assert.equal(String(hSubmit.find('StatusScreen')[0].props.description).includes('Hệ thống đã nhận báo cáo'), true);
  hSubmit.button('Theo dõi trạng thái sự cố').props.onPress();
  await hSubmit.flush();
  assert.equal(hSubmit.text().includes('INC-AUTO99'), true);
  hSubmit.unmount();
});

test('guest incident lookup renders open, queued, en-route without ETA, and on-site summary/next-step and refreshes actively', async () => {
  const payloads = [
    {
      id: 'inc-1',
      referenceCode: 'INC-REFRESH1',
      type: 'Compartment',
      category: 'CannotOpenCompartment',
      status: 0,
      workflowStage: 0,
      title: 'Ngăn A01 kẹt',
      lockerCode: 'LKR-A',
      lockerAddress: 'Sảnh A',
      compartmentCode: 'A01',
      resolutionSummary: null,
      createdAt: '2026-11-28T09:00:00Z',
      updatedAt: '2026-11-28T09:00:00Z',
      resolvedAt: null,
      activeDispatch: null,
      timeline: [{ actionType: 'Created', notes: 'Hệ thống đã nhận báo cáo.', createdAt: '2026-11-28T09:00:00Z' }],
    },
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
  // 1. Submitted / Open
  assert.equal(normalizedText().includes('Đã gửi báo cáo'), true);
  assert.equal(normalizedText().includes('Nhân viên vận hành sẽ tiếp nhận'), true);
  assert.equal(normalizedText().includes('Chưa có giờ đến dự kiến'), false);

  // 2. Queued
  h.button('Làm mới trạng thái').props.onPress();
  await h.flush();
  assert.equal(normalizedText().includes('Đã xếp lịch kiểm tra tại tủ'), true);
  assert.equal(normalizedText().includes('Chờ nhân viên xuất phát đến tủ'), true);
  assert.equal(normalizedText().includes('Nhân viên đang đến tủ'), false);
  assert.equal(normalizedText().includes('Chưa có giờ đến dự kiến'), false);

  // 3. EnRoute without ETA
  h.button('Làm mới trạng thái').props.onPress();
  await h.flush();
  assert.equal(lookupCalls.length, 3);
  assert.equal(lookupCalls[2][2], 'SECRET-TOKEN');
  assert.equal(normalizedText().includes('Nhân viên đang đến tủ'), true);
  assert.equal(normalizedText().includes('Nhân viên kiểm tra tại tủ'), true);
  assert.equal(normalizedText().includes('Dự kiến đến lúc'), false);
  assert.equal(normalizedText().includes('Chưa có giờ đến dự kiến'), true);

  // 4. OnSite
  h.button('Làm mới trạng thái').props.onPress();
  await h.flush();
  assert.equal(lookupCalls.length, 4);
  assert.equal(normalizedText().includes('Nhân viên đã có mặt tại tủ'), true);
  assert.equal(normalizedText().includes('Nhân viên kiểm tra tại tủ'), true);
  assert.equal(normalizedText().includes('Chưa có giờ đến dự kiến'), false);
  h.unmount();
});

test('guest incident lookup hides stale card on either input edit, cancels overlapping/late responses & loading state, and refreshes only the verified pair', async () => {
  const makeDeferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
  const makeDetail = (referenceCode, title, workflowStage = 3) => ({
    id: `id-${referenceCode}`,
    referenceCode,
    type: 'Compartment',
    category: 'CannotOpenCompartment',
    status: 1,
    workflowStage,
    title,
    lockerCode: 'LKR-A',
    lockerAddress: 'Sảnh A',
    compartmentCode: 'A01',
    resolutionSummary: null,
    createdAt: '2026-11-28T09:00:00Z',
    updatedAt: '2026-11-28T09:10:00Z',
    resolvedAt: null,
    activeDispatch: workflowStage === 4
      ? { id: 'disp-b', status: 1, operatorUserId: null, operatorName: null, estimatedMinutes: null, estimatedArrivalAt: null, departedAt: '2026-11-28T09:10:00Z', arrivedAt: null, affectedIncidentCount: 0 }
      : { id: 'disp-a', status: 0, operatorUserId: null, operatorName: null, estimatedMinutes: null, estimatedArrivalAt: null, departedAt: null, arrivedAt: null, affectedIncidentCount: 0 },
    timeline: [{ actionType: 'Created', notes: 'Hệ thống đã nhận báo cáo.', createdAt: '2026-11-28T09:00:00Z' }],
  });

  const pending = [];
  const calls = [];
  const h = harness(true, {
    search: '?screen=incident-lookup',
    api: {
      getGuestIncidentStatus: (...args) => {
        calls.push(args);
        const d = makeDeferred();
        pending.push(d);
        return d.promise;
      },
    },
  });
  h.debounce();
  await h.flush();

  // 1. Lookup A succeeds
  h.find('TextField')[0].props.onChange('INC-AAAA1111');
  h.find('TextField')[1].props.onChange('TOKEN-A');
  await h.flush();
  void h.find('Form')[0].props.onSubmit({ preventDefault() {} });
  await h.flush();
  pending[0].resolve(makeDetail('INC-AAAA1111', 'Sự cố A ban đầu', 3));
  await h.flush();
  assert.equal(h.text().includes('INC-AAAA1111'), true);
  assert.equal(h.text().includes('Sự cố A ban đầu'), true);
  assert.equal(Boolean(h.button('Làm mới trạng thái')), true);

  // 2. Editing reference clears stale card A & hides Refresh button
  h.find('TextField')[0].props.onChange('INC-BBBB2222');
  await h.flush();
  assert.equal(h.text().includes('INC-AAAA1111'), false);
  assert.equal(h.text().includes('Sự cố A ban đầu'), false);
  assert.equal(h.button('Làm mới trạng thái'), undefined);

  // 3. Re-lookup A, then edit token -> clears stale card A & invalidates late response
  h.find('TextField')[0].props.onChange('INC-AAAA1111');
  await h.flush();
  void h.find('Form')[0].props.onSubmit({ preventDefault() {} });
  await h.flush();
  pending[1].resolve(makeDetail('INC-AAAA1111', 'Sự cố A lần 2', 3));
  await h.flush();
  assert.equal(h.text().includes('Sự cố A lần 2'), true);

  h.find('TextField')[1].props.onChange('TOKEN-B');
  await h.flush();
  assert.equal(h.text().includes('Sự cố A lần 2'), false);
  assert.equal(h.button('Làm mới trạng thái'), undefined);

  // 4. Start request 3 (slow), edit input before it finishes -> clears loading & ignores late failure
  h.find('TextField')[0].props.onChange('INC-SLOW1111');
  await h.flush();
  void h.find('Form')[0].props.onSubmit({ preventDefault() {} });
  await h.flush();
  assert.equal(h.button('Đang tra cứu...').props.isPending, true);

  h.find('TextField')[0].props.onChange('INC-BBBB2222');
  await h.flush();
  assert.equal(h.button('Tra cứu trạng thái').props.isPending, false);

  pending[2].reject(new DeliveryApiError('Not found', 404, 'incident/not_found'));
  await h.flush();
  assert.equal(h.find('ApiErrorCard').length, 0);
  assert.equal(h.button('Tra cứu trạng thái').props.isPending, false);

  // 5. Overlapping requests: req 4 starts for C, req 5 starts for B; req 5 succeeds with B, then late req 4 fails/resolves -> must NOT clear B or error or flip loading
  h.find('TextField')[0].props.onChange('INC-CCCC3333');
  h.find('TextField')[1].props.onChange('TOKEN-C');
  await h.flush();
  void h.find('Form')[0].props.onSubmit({ preventDefault() {} });
  await h.flush();
  assert.equal(h.button('Đang tra cứu...').props.isPending, true);

  h.find('TextField')[0].props.onChange('INC-BBBB2222');
  h.find('TextField')[1].props.onChange('TOKEN-B');
  await h.flush();
  void h.find('Form')[0].props.onSubmit({ preventDefault() {} });
  await h.flush();

  pending[4].resolve(makeDetail('INC-BBBB2222', 'Sự cố B hợp lệ', 4));
  await h.flush();
  assert.equal(h.text().includes('Sự cố B hợp lệ'), true);
  assert.equal(h.button('Tra cứu trạng thái').props.isPending, false);

  // Late rejection of req 4 (index 3) does not wipe out B or show error
  pending[3].reject(new DeliveryApiError('Forbidden', 403, 'incident/forbidden'));
  await h.flush();
  assert.equal(h.text().includes('Sự cố B hợp lệ'), true);
  assert.equal(h.find('ApiErrorCard').length, 0);

  // 6. Refresh uses verified pair (INC-BBBB2222, TOKEN-B) and updates B
  h.button('Làm mới trạng thái').props.onPress();
  await h.flush();
  assert.equal(calls.at(-1)[0], 'INC-BBBB2222');
  assert.equal(calls.at(-1)[2], 'TOKEN-B');
  pending[5].resolve(makeDetail('INC-BBBB2222', 'Sự cố B sau làm mới', 4));
  await h.flush();
  assert.equal(h.text().includes('Sự cố B sau làm mới'), true);

  h.unmount();
});

test('guest incident report uses native radio group with 5 options, clear focus outline, and >=4.5:1 button/hint contrast', async () => {
  const h = await flow();
  h.find('WelcomeScreen')[0].props.onReport();
  await h.flush();

  const group = h.find('div').find(node => node.props.role === 'radiogroup');
  assert.equal(group?.props['aria-labelledby'], 'guest-incident-type-heading');

  const radios = h.find('input').filter(node => node.props.type === 'radio');
  assert.equal(radios.length, 5);
  assert.equal(radios.every(node => node.props.name === 'guest-incident-type' && node.props.checked === false), true);
  assert.equal(radios.every(node => (node.props.className ?? '').includes('border-[#667085]')), true);
  assert.equal(h.find('label').some(node => (node.props.className ?? '').includes('has-[input:focus-visible]:outline-2')), true);

  // Select each of the 5 options and confirm checked state updates exclusively.
  for (const radio of radios) {
    radio.props.onChange();
    await h.flush();
    const updated = h.find('input').filter(node => node.props.type === 'radio');
    assert.deepEqual(updated.map(n => n.props.checked), updated.map(n => n.props.value === radio.props.value));
  }

  const submitBtn = h.button('Gửi báo cáo sự cố');
  assert.equal(submitBtn.props.className.includes('bg-[#C43B00]'), true);
  assert.equal(submitBtn.props.className.includes('text-white'), true);
  assert.equal(h.text().replace(/\s+/g, ' ').includes('Bộ phận vận hành của Locker LKR-A'), true);
  assert.equal(h.find('p').some(n => (n.props.className ?? '').includes('text-[#595959]')), true);
  h.unmount();
});

test('guest incident lookup pre-mounts role="alert" live region, keeps focus on async error/retry, and avoids duplicate announcement', async () => {
  const makeDeferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
  const pending = [];
  const h = harness(true, {
    search: '?screen=incident-lookup',
    api: {
      getGuestIncidentStatus: () => {
        const d = makeDeferred();
        pending.push(d);
        return d.promise;
      },
    },
  });
  h.debounce();
  await h.flush();

  const collectNodes = (node, acc = []) => {
    if (Array.isArray(node)) node.forEach(item => collectNodes(item, acc));
    else if (node && typeof node === 'object') {
      acc.push(node);
      collectNodes(node.props?.children, acc);
    }
    return acc;
  };
  const findAlertRegion = () => h.find('div').find(node => node.props.id === 'lookup-error');

  // Pre-mounted alert region exists before any submit, with aria-atomic="true" and no redundant aria-live.
  const regionBefore = findAlertRegion();
  assert.equal(regionBefore?.props.role, 'alert');
  assert.equal(regionBefore?.props['aria-atomic'], 'true');
  assert.equal(regionBefore?.props['aria-live'], undefined);
  assert.equal(h.find('div').filter(node => node.props.role === 'alert').length, 1);
  assert.equal(collectNodes(regionBefore?.props.children).some(node => node.type?.name === 'ApiErrorCard' || node.type === 'ApiErrorCard'), false);

  const focused = [];
  const inputs = h.find('Input');
  inputs[0].props.ref.current = { focus: () => focused.push('ref') };
  inputs[1].props.ref.current = { focus: () => focused.push('token') };

  // 1. Submit invalid reference + token -> async 404 renders error inside pre-mounted #lookup-error without moving focus.
  h.find('TextField')[0].props.onChange('SAI');
  h.find('TextField')[1].props.onChange('EXAMPLE-INVALID');
  await h.flush();
  void h.find('Form')[0].props.onSubmit({ preventDefault() {} });
  await h.flush();

  pending[0].reject(new DeliveryApiError('Not found', 404, 'incident/not_found'));
  await h.flush();

  const expectedMessage = 'Kiểm tra lại cả hai mã được cấp khi gửi báo cáo rồi thử lại.';
  const regionAfterError = findAlertRegion();
  const errorCards = collectNodes(regionAfterError?.props.children).filter(node => node.type?.name === 'ApiErrorCard');
  assert.equal(errorCards.length, 1);
  assert.equal(errorCards[0].props.message, expectedMessage);
  const cardTree = collectNodes(errorCards[0].type(errorCards[0].props));
  assert.equal(cardTree.find(node => node.type === 'TriangleExclamation')?.props['aria-hidden'], 'true');
  assert.equal(h.find('div').filter(node => node.props.role === 'alert').length, 1);
  assert.equal(cardTree.some(node => node.props['aria-live'] !== undefined || node.props.role === 'alert'), false);
  assert.deepEqual(focused, []);
  assert.equal(h.find('Input')[0].props['aria-describedby'], undefined);
  assert.equal(h.find('Input')[1].props['aria-describedby'], undefined);

  // 2. Retry with the same invalid codes -> clears while pending, then repopulates #lookup-error without stealing focus.
  void h.find('Form')[0].props.onSubmit({ preventDefault() {} });
  await h.flush();
  assert.equal(Boolean(findAlertRegion()), true);
  assert.equal(h.find('ApiErrorCard').length, 0);

  pending[1].reject(new DeliveryApiError('Not found', 404, 'incident/not_found'));
  await h.flush();
  assert.equal(collectNodes(findAlertRegion()?.props.children).find(node => node.type?.name === 'ApiErrorCard')?.props.message, expectedMessage);
  assert.deepEqual(focused, []);

  // 3. Clearing fields and submitting empty clears #lookup-error and focuses first invalid field instead.
  h.find('TextField')[0].props.onChange('');
  h.find('TextField')[1].props.onChange('');
  await h.flush();
  void h.find('Form')[0].props.onSubmit({ preventDefault() {} });
  await h.flush();
  assert.equal(h.find('ApiErrorCard').length, 0);
  assert.deepEqual(focused, ['ref']);

  h.unmount();
});

test('guest incident lookup links errors via stable aria-describedby, uses #B42318 contrast, clears link on edit, and focuses first invalid field', async () => {
  const h = await flow();
  h.find('WelcomeScreen')[0].props.onLookup();
  await h.flush();

  const focused = [];
  const inputsBefore = h.find('Input');
  assert.equal(inputsBefore[0].props['aria-describedby'], undefined);
  assert.equal(inputsBefore[1].props['aria-describedby'], undefined);
  // Pre-mounted polite live regions exist before submit/error so Enter inside a focused field announces cleanly.
  assert.equal(h.find('p').find(n => n.props.id === 'lookup-reference-error')?.props['aria-live'], 'polite');
  assert.equal(h.find('p').find(n => n.props.id === 'lookup-token-error')?.props['aria-live'], 'polite');

  inputsBefore[0].props.ref.current = {
    focus: () => {
      assert.equal(h.find('TextField')[0].props.isInvalid, true);
      assert.equal(h.find('Input')[0].props['aria-describedby'], 'lookup-reference-error');
      focused.push('ref');
    },
  };
  inputsBefore[1].props.ref.current = {
    focus: () => {
      assert.equal(h.find('TextField')[1].props.isInvalid, true);
      assert.equal(h.find('Input')[1].props['aria-describedby'], 'lookup-token-error');
      focused.push('token');
    },
  };

  void h.find('Form')[0].props.onSubmit({ preventDefault() {} });
  // Must not move focus synchronously before React commits aria-invalid and aria-describedby.
  assert.deepEqual(focused, []);
  await h.flush();

  assert.deepEqual(focused, ['ref']);
  const inputsInvalid = h.find('Input');
  assert.equal(inputsInvalid[0].props['aria-describedby'], 'lookup-reference-error');
  assert.equal(inputsInvalid[1].props['aria-describedby'], 'lookup-token-error');

  const refErrNode = h.find('p').find(n => n.props.id === 'lookup-reference-error');
  const tokenErrNode = h.find('p').find(n => n.props.id === 'lookup-token-error');
  assert.equal(refErrNode?.props.className.includes('text-[#B42318]'), true);
  assert.equal(tokenErrNode?.props.className.includes('text-[#B42318]'), true);

  // Typing a reference updates error link and focuses token input after commit if token is still empty.
  h.find('TextField')[0].props.onChange('INC-1234ABCD');
  await h.flush();
  const inputsHalf = h.find('Input');
  assert.equal(inputsHalf[0].props['aria-describedby'], undefined);
  assert.equal(inputsHalf[1].props['aria-describedby'], 'lookup-token-error');
  void h.find('Form')[0].props.onSubmit({ preventDefault() {} });
  assert.deepEqual(focused, ['ref']);
  await h.flush();
  assert.deepEqual(focused, ['ref', 'token']);

  // Leave lookup ("Quay lại") and reopen it -> first empty submit after reopen must still focus.
  h.find('AppHeader')[0].props.goBack();
  await h.flush();
  h.find('WelcomeScreen')[0].props.onLookup();
  await h.flush();
  const inputsReopened = h.find('Input');
  inputsReopened[0].props.ref.current = {
    focus: () => {
      assert.equal(h.find('TextField')[0].props.isInvalid, true);
      assert.equal(h.find('Input')[0].props['aria-describedby'], 'lookup-reference-error');
      focused.push('reopen-ref');
    },
  };
  void h.find('Form')[0].props.onSubmit({ preventDefault() {} });
  assert.deepEqual(focused, ['ref', 'token']);
  await h.flush();
  assert.deepEqual(focused, ['ref', 'token', 'reopen-ref']);

  h.unmount();
});
