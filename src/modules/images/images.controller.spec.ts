import { Test, TestingModule } from '@nestjs/testing';
import { ImagesController } from './images.controller';
import { ImagesService } from './images.service';
import { Role } from '../users/enums/role.enum';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { JobsService } from '../processing/jobs.service';

describe('ImagesController', () => {
  let controller: ImagesController;
  let service: ImagesService;

  const mockImagesService = {
    findAllImages: jest.fn(),
    searchImages: jest.fn(),
    findOneImage: jest.fn(),
    updateImage: jest.fn(),
    reprocessImage: jest.fn(),
    removeImage: jest.fn(),
  };

  const mockJobsService = {
    start: jest.fn(),
  };

  const normalUser: AuthUser = {
    id: 'user-id-123',
    email: 'user@test.com',
    roles: [Role.USER],
    tokenVersion: 0,
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [ImagesController],
      providers: [
        {
          provide: ImagesService,
          useValue: mockImagesService,
        },
        {
          provide: JobsService,
          useValue: mockJobsService,
        },
      ],
    }).compile();

    controller = module.get<ImagesController>(ImagesController);
    service = module.get<ImagesService>(ImagesService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('findAll', () => {
    it('should return paginated images list', async () => {
      const query = { page: 1, limit: 10 };
      const expected = {
        items: [],
        totalItems: 0,
        totalPages: 0,
        currentPage: 1,
      };
      mockImagesService.findAllImages.mockResolvedValue(expected);

      const result = await controller.findAll(query, normalUser);
      expect(service.findAllImages).toHaveBeenCalledWith(query, normalUser);
      expect(result).toEqual(expected);
    });
  });

  describe('search', () => {
    it('should delegate name search to the service', async () => {
      const query = { q: 'praia', page: 1, limit: 10 };
      const expected = { items: [], page: 1, limit: 10, total: 0 };
      mockImagesService.searchImages.mockResolvedValue(expected);

      const result = await controller.search(query, normalUser);
      expect(service.searchImages).toHaveBeenCalledWith(query, normalUser);
      expect(result).toEqual(expected);
    });
  });

  describe('findOne', () => {
    it('should return a single image by id', async () => {
      const imageId = 'img-123';
      const expected = { _id: imageId, originalName: 'test.jpg' };
      mockImagesService.findOneImage.mockResolvedValue(expected);

      const result = await controller.findOne(imageId, normalUser);
      expect(service.findOneImage).toHaveBeenCalledWith(imageId, normalUser);
      expect(result).toEqual(expected);
    });
  });

  describe('update', () => {
    it('should update image metadata', async () => {
      const imageId = 'img-123';
      const dto = { originalName: 'updated.jpg' };
      const expected = { _id: imageId, originalName: 'updated.jpg' };
      mockImagesService.updateImage.mockResolvedValue(expected);

      const result = await controller.update(imageId, dto, normalUser);
      expect(service.updateImage).toHaveBeenCalledWith(
        imageId,
        dto,
        normalUser,
      );
      expect(result).toEqual(expected);
    });
  });

  describe('reprocess', () => {
    it('should reprocess image with effect', async () => {
      const imageId = 'img-123';
      const body = { effect: 'enhance' };
      const expected = { _id: imageId, status: 'processing' };
      mockImagesService.reprocessImage.mockResolvedValue(expected);

      const result = await controller.reprocess(imageId, body, normalUser);
      expect(service.reprocessImage).toHaveBeenCalledWith(
        imageId,
        body,
        normalUser,
      );
      expect(result).toEqual(expected);
    });

    it('should delegate to the jobs service when modelId is present', async () => {
      const imageId = 'img-123';
      const body = {
        effect: 'detect-objects',
        modelId: 'mdl_detect',
        parameters: { confidence: 0.8 },
      };
      const expected = {
        jobId: 'job-uuid',
        status: 'queued',
        duplicate: false,
        progress: 0,
        attempt: 1,
      };
      mockJobsService.start.mockResolvedValue(expected);

      const result = await controller.reprocess(imageId, body, normalUser);

      expect(mockJobsService.start).toHaveBeenCalledWith(
        imageId,
        body,
        normalUser,
      );
      expect(mockImagesService.reprocessImage).not.toHaveBeenCalled();
      expect(result).toEqual(expected);
    });

    it('should trim modelId before delegating to the jobs service', async () => {
      const imageId = 'img-123';
      const body = { effect: 'detect-objects', modelId: '  mdl_detect  ' };
      const expected = { jobId: 'job-uuid', status: 'queued' };
      mockJobsService.start.mockResolvedValue(expected);

      const result = await controller.reprocess(imageId, body, normalUser);

      expect(mockJobsService.start).toHaveBeenCalledWith(
        imageId,
        { effect: 'detect-objects', modelId: 'mdl_detect' },
        normalUser,
      );
      expect(mockImagesService.reprocessImage).not.toHaveBeenCalled();
      expect(result).toEqual(expected);
    });
  });

  describe('startProcessing', () => {
    it('should delegate processing start to the jobs service', async () => {
      const imageId = 'img-123';
      const body = {
        effect: 'detect-objects',
        parameters: { confidence: 0.8 },
      };
      const expected = {
        id: 'job-1',
        jobId: 'job-uuid',
        imageId,
        effect: 'detect-objects',
        modelId: 'mdl_detect',
        status: 'queued',
        stage: 'preparation',
        parameters: { confidence: 0.8 },
        effectiveAiConfig: null,
        correlationId: 'correlation-1',
        duplicate: false,
        createdAt: new Date(),
      };
      mockJobsService.start.mockResolvedValue(expected);

      const result = await controller.startProcessing(
        imageId,
        body,
        normalUser,
      );
      expect(mockJobsService.start).toHaveBeenCalledWith(
        imageId,
        body,
        normalUser,
      );
      expect(result).toEqual(expected);
    });
  });

  describe('remove', () => {
    it('should remove an image', async () => {
      const imageId = 'img-123';
      mockImagesService.removeImage.mockResolvedValue(undefined);

      await expect(
        controller.remove(imageId, normalUser),
      ).resolves.toBeUndefined();
      expect(service.removeImage).toHaveBeenCalledWith(imageId, normalUser);
    });
  });
});
