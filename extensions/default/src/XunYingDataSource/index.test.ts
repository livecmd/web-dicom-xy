jest.mock('@ohif/core', () => ({
  DicomMetadataStore: {},
  IWebApiDataSource: {
    create: jest.fn(implementation => implementation),
  },
  utils: {
    splitComma: (values: string[]) =>
      values.flatMap(value =>
        String(value)
          .split(',')
          .map(item => item.trim())
          .filter(Boolean)
      ),
  },
  classes: {
    MetadataProvider: {},
  },
}));

import { createXunYingApi } from './index';
import { fetchJson } from './utils/httpClient';

describe('XunYingDataSource URL params', () => {
  const dataSource = createXunYingApi(
    {
      name: 'xunying',
      baseUrl: '/webpacs/api',
      hospital: '',
      token: '',
    },
    {}
  );

  it('reads production studyuid query params directly', () => {
    const studyInstanceUIDs = dataSource.getStudyInstanceUIDs({
      params: {},
      query: new URLSearchParams('hospital=shapyy&studyuid=1.2.840.1&token=abc'),
    });

    expect(studyInstanceUIDs).toEqual(['1.2.840.1']);
  });

  it('keeps legacy StudyInstanceUIDs query params working', () => {
    const studyInstanceUIDs = dataSource.getStudyInstanceUIDs({
      params: {},
      query: new URLSearchParams('StudyInstanceUIDs=1.2.840.2&hospital=shapyy'),
    });

    expect(studyInstanceUIDs).toEqual(['1.2.840.2']);
  });

  it('loads AI results from the screening endpoint with URL credentials', async () => {
    const screeningResponse = {
      data: [{ seriesuid: '1.2.840.series', airesults: { nodule_1: {} } }],
    };
    const originalFetch = (global as any).fetch;
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(screeningResponse),
    } as Response);
    (global as any).fetch = fetchMock;
    const screeningDataSource = createXunYingApi(
      {
        name: 'xunying',
        baseUrl: '/webpacs/api',
        hospital: '',
        token: '',
      },
      {}
    );
    screeningDataSource.initialize({
      params: {},
      query: new URLSearchParams('hospital=ccfcyy&token=test-token'),
    });

    await expect(screeningDataSource.getAIResults('2609021645305')).resolves.toEqual(
      screeningResponse
    );
    await expect(screeningDataSource.getAIResults('2609021645305')).resolves.toEqual(
      screeningResponse
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [requestUrl, requestOptions] = fetchMock.mock.calls[0];
    expect(requestUrl).toContain('/webpacs/api/aiscreening?');
    expect(requestUrl).toContain('hospital=ccfcyy');
    expect(requestUrl).toContain('studyuid=2609021645305');
    expect(requestOptions).toMatchObject({
      method: 'GET',
      headers: { token: 'test-token', Accept: 'application/json' },
    });

    if (originalFetch) {
      (global as any).fetch = originalFetch;
    } else {
      delete (global as any).fetch;
    }
  });
});

describe('optional XunYing AI screening results', () => {
  const config = {
    name: 'xunying',
    baseUrl: '/webpacs/api',
    hospital: 'test-hospital',
    token: '',
  };
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;
  let dataSource;

  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock;
    dataSource = createXunYingApi({ ...config }, {});
    dataSource.initialize({ params: {}, query: new URLSearchParams() });
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it.each([
    [404, '<html>Not Found</html>', null],
    [204, '', null],
    [200, '', null],
    [200, '  \r\n  ', null],
    [200, 'null', null],
    [200, '[]', []],
    [200, '{}', {}],
    [200, '{"data":[]}', { data: [] }],
    [200, '{"data":null}', { data: null }],
  ])('accepts missing results with status %s and body %j', async (status, body, expected) => {
    fetchMock.mockResolvedValue({
      ok: status === 200 || status === 204,
      status,
      text: async () => body,
    });

    await expect(dataSource.getAIResults('study-1')).resolves.toEqual(expected);
    await expect(dataSource.getAIResults('study-1')).resolves.toEqual(expected);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([401, 500])('preserves unexpected HTTP errors (%s) and allows retrying', async status => {
    fetchMock.mockResolvedValueOnce({ ok: false, status });
    await expect(dataSource.getAIResults('study-1')).rejects.toThrow();

    const results = { data: [{ seriesuid: 'series-1', airesults: {} }] };
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(results),
    });
    await expect(dataSource.getAIResults('study-1')).resolves.toEqual(results);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('still rejects missing study metadata', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404 });

    await expect(fetchJson(config, '/webpacs/api/study')).rejects.toThrow('404');
  });
});
