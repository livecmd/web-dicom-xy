import { defaultRouteInit } from './defaultRouteInit';

jest.mock('@ohif/core', () => ({
  DicomMetadataStore: {
    EVENTS: { INSTANCES_ADDED: 'instances-added' },
    subscribe: jest.fn(() => ({ unsubscribe: jest.fn() })),
    getStudy: jest.fn(() => ({ StudyInstanceUID: 'study-1' })),
  },
  log: { time: jest.fn(), timeEnd: jest.fn() },
  utils: { getSplitParam: jest.fn() },
  Enums: { TimingEnum: {} },
}));

function createRouteContext(getAIResults) {
  const seriesLoader = {
    start: jest.fn().mockResolvedValue({ SeriesInstanceUID: 'series-1' }),
  };
  const services = {
    displaySetService: {
      getActiveDisplaySets: () => [{ StudyInstanceUID: 'study-1', SeriesInstanceUID: 'series-1' }],
      EVENTS: { DISPLAY_SETS_ADDED: 'display-sets-added' },
      subscribe: jest.fn(),
    },
    hangingProtocolService: {
      filterSeriesRequiredForRun: (_id, series) => ({ requiredSeries: series, remaining: [] }),
      run: jest.fn(),
    },
    customizationService: { getCustomization: jest.fn() },
    viewportGridService: {
      EVENTS: { VIEWPORTS_READY: 'viewports-ready', GRID_STATE_CHANGED: 'grid-state-changed' },
      subscribe: jest.fn(),
    },
    aiNoduleService: {
      setStudyLoading: jest.fn(),
      setStudyResults: jest.fn().mockReturnValue([]),
      setStudyError: jest.fn(),
    },
  };
  const context = {
    servicesManager: { services },
    commandsManager: { getCommand: jest.fn().mockReturnValue({}), run: jest.fn() },
    studyInstanceUIDs: ['study-1'],
    dataSource: {
      retrieve: { series: { metadata: jest.fn().mockResolvedValue([seriesLoader]) } },
      getAIResults,
    },
  };
  return { context, services, seriesLoader };
}

describe('optional AI screening during route initialization', () => {
  it('still applies nodule annotations when screening returns records', async () => {
    const detections = { data: [{ airesults: { nodule_1: {} } }] };
    const { context, services } = createRouteContext(jest.fn().mockResolvedValue(detections));
    services.aiNoduleService.setStudyResults.mockReturnValue([{ id: 'nodule_1' }]);

    await defaultRouteInit(context as any, 'default', 0);

    expect(services.hangingProtocolService.run).toHaveBeenCalled();
    expect(context.commandsManager.run).toHaveBeenCalledWith('displayAINoduleDetections', {
      studyInstanceUID: 'study-1',
      detections,
    });
  });

  it.each([null, [], {}, { data: [] }, { data: null }])(
    'loads images without applying nodule annotations for empty results %j',
    async detections => {
      const { context, services, seriesLoader } = createRouteContext(
        jest.fn().mockResolvedValue(detections)
      );

      await defaultRouteInit(context as any, 'default', 0);

      expect(seriesLoader.start).toHaveBeenCalledTimes(1);
      expect(services.hangingProtocolService.run).toHaveBeenCalled();
      expect(services.aiNoduleService.setStudyResults).toHaveBeenCalledWith('study-1', detections);
      expect(services.aiNoduleService.setStudyError).not.toHaveBeenCalled();
      expect(context.commandsManager.run).not.toHaveBeenCalled();
      expect(services.viewportGridService.subscribe).not.toHaveBeenCalled();
    }
  );

  it('finishes image initialization while the screening request is still pending', async () => {
    let resolveScreening: (value: null) => void;
    const pendingScreening = new Promise(resolve => {
      resolveScreening = resolve;
    });
    const { context, services, seriesLoader } = createRouteContext(() => pendingScreening);

    await defaultRouteInit(context as any, 'default', 0);

    expect(seriesLoader.start).toHaveBeenCalledTimes(1);
    expect(services.hangingProtocolService.run).toHaveBeenCalled();
    expect(services.aiNoduleService.setStudyResults).not.toHaveBeenCalled();
    resolveScreening(null);
    await pendingScreening;
  });

  it('keeps image initialization successful when screening fails unexpectedly', async () => {
    const error = new Error('screening unavailable');
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { context, services, seriesLoader } = createRouteContext(
        jest.fn().mockRejectedValue(error)
      );

      await defaultRouteInit(context as any, 'default', 0);

      expect(seriesLoader.start).toHaveBeenCalledTimes(1);
      expect(services.hangingProtocolService.run).toHaveBeenCalled();
      expect(services.aiNoduleService.setStudyError).toHaveBeenCalledWith('study-1', error);
      expect(context.commandsManager.run).not.toHaveBeenCalled();
    } finally {
      warning.mockRestore();
    }
  });
});
