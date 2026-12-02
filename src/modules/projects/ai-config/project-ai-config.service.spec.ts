import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import { AiModelCatalogueService } from '../../processing/ai/ai-model-catalogue.service';
import { Role } from '../../users/enums/role.enum';
import type { AuthUser } from '../../auth/strategies/jwt.strategy';
import { ProjectsService } from '../projects.service';
import { Project } from '../schemas/project.schema';
import { ParameterValidatorService } from './parameter-validator.service';
import { ProjectAiConfigService } from './project-ai-config.service';

describe('ProjectAiConfigService', () => {
  const user: AuthUser = {
    id: new Types.ObjectId().toString(),
    email: 'owner@test.com',
    roles: [Role.USER],
    tokenVersion: 0,
  };
  const projectId = new Types.ObjectId().toString();
  let service: ProjectAiConfigService;
  let project: { aiConfig: unknown; save: jest.Mock };
  let projectsService: {
    findProjectWithAccess: jest.Mock;
    findProjectForOwner: jest.Mock;
  };

  beforeEach(async () => {
    project = { aiConfig: null, save: jest.fn().mockResolvedValue(undefined) };
    projectsService = {
      findProjectWithAccess: jest.fn().mockResolvedValue(project),
      findProjectForOwner: jest.fn().mockResolvedValue(project),
    };
    const catalogue = new AiModelCatalogueService(
      new ConfigService({
        AI_MODEL_CATALOGUE: JSON.stringify([
          {
            id: 'mdl_detect',
            name: 'Detector',
            provider: 'PixPro',
            description: 'Detector',
            endpoint: 'https://ai.example.test/detect',
            parameters: {
              confidence: {
                type: 'number',
                default: 0.5,
                min: 0,
                max: 1,
                description: 'Confiança',
              },
            },
          },
        ]),
      }),
    );
    const module = await Test.createTestingModule({
      providers: [
        ProjectAiConfigService,
        ParameterValidatorService,
        { provide: AiModelCatalogueService, useValue: catalogue },
        {
          provide: getModelToken(Project.name),
          useValue: {
            findById: jest.fn().mockReturnValue({
              select: jest.fn().mockReturnValue({
                exec: jest.fn().mockResolvedValue(project),
              }),
            }),
          },
        },
        { provide: ProjectsService, useValue: projectsService },
      ],
    }).compile();

    service = module.get(ProjectAiConfigService);
  });

  it('herda os defaults do catálogo quando o projeto não tem configuração', async () => {
    const response = await service.get(projectId, user);

    expect(projectsService.findProjectWithAccess).toHaveBeenCalledWith(
      projectId,
      user,
    );
    expect(response).toMatchObject({
      projectId,
      modelId: null,
      overrides: {},
      defaults: { confidence: 0.5 },
      effective: {
        modelId: 'mdl_detect',
        parameters: { confidence: 0.5 },
        sources: {
          modelId: 'catalogue',
          parameters: { confidence: 'catalogue' },
        },
      },
    });
  });

  it('salva override e o reutiliza na leitura e no job', async () => {
    const updated = await service.update(
      projectId,
      { modelId: 'mdl_detect', parameters: { confidence: 0.8 } },
      user,
    );

    expect(projectsService.findProjectForOwner).toHaveBeenCalledWith(
      projectId,
      user,
    );
    expect(project.save).toHaveBeenCalledTimes(1);
    expect(updated.overrides).toEqual({ confidence: 0.8 });
    expect(updated.effective!.parameters).toEqual({ confidence: 0.8 });
    expect(updated.effective!.sources.parameters).toEqual({
      confidence: 'project',
    });

    const resolved = await service.resolveForProject(projectId);
    expect(resolved.modelId).toBe('mdl_detect');
    expect(resolved.parameters).toEqual({ confidence: 0.8 });
  });

  it('ignora apenas os parâmetros salvos ao resolver para um job quando solicitado', async () => {
    project.aiConfig = {
      modelId: 'mdl_detect',
      parameters: { confidence: 2 },
    };

    await expect(service.resolveForProject(projectId)).rejects.toMatchObject({
      response: {
        errors: [
          {
            field: 'parameters.confidence',
            reason: 'Deve ser menor ou igual a 1.',
          },
        ],
      },
    });

    const resolved = await service.resolveForProject(projectId, {
      ignoreProjectParameters: true,
    });
    expect(resolved.modelId).toBe('mdl_detect');
    expect(resolved.parameters).toEqual({ confidence: 0.5 });
    expect(resolved.sources.parameters).toEqual({ confidence: 'catalogue' });
  });

  it('valida também os overrides salvos quando o payload omite parâmetros', async () => {
    project.aiConfig = {
      modelId: 'mdl_detect',
      parameters: { confidence: 2 },
    };

    await expect(
      service.validate(projectId, { modelId: 'mdl_detect' }, user),
    ).rejects.toMatchObject({
      response: {
        errors: [
          {
            field: 'parameters.confidence',
            reason: 'Deve ser menor ou igual a 1.',
          },
        ],
      },
    });
    expect(project.save).not.toHaveBeenCalled();
  });

  it('limpa modelo e parâmetros quando recebe null e mapa vazio', async () => {
    project.aiConfig = {
      modelId: 'mdl_detect',
      parameters: { confidence: 0.8 },
    };

    const response = await service.update(
      projectId,
      { modelId: null, parameters: {} },
      user,
    );

    expect(response.modelId).toBeNull();
    expect(response.overrides).toEqual({});
    expect(response.effective!.parameters).toEqual({ confidence: 0.5 });
    expect(project.aiConfig).toEqual({ modelId: null, parameters: {} });
  });

  it('mantém os valores salvos quando o payload omite os campos', async () => {
    project.aiConfig = {
      modelId: 'mdl_detect',
      parameters: { confidence: 0.7 },
    };

    const response = await service.update(projectId, {}, user);

    expect(response.modelId).toBe('mdl_detect');
    expect(response.overrides).toEqual({ confidence: 0.7 });
  });

  it('valida sem salvar e devolve erro com o nome do parâmetro', async () => {
    await expect(
      service.validate(projectId, { parameters: { confidence: 2 } }, user),
    ).rejects.toMatchObject({
      response: {
        errors: [
          {
            field: 'parameters.confidence',
            reason: 'Deve ser menor ou igual a 1.',
          },
        ],
      },
    });
    expect(project.save).not.toHaveBeenCalled();
  });

  it('rejeita modelo desconhecido', async () => {
    await expect(
      service.validate(projectId, { modelId: 'unknown' }, user),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('exige proprietário estrito para atualizar', async () => {
    projectsService.findProjectForOwner.mockRejectedValue(
      new ForbiddenException(
        'Apenas o proprietário pode alterar este projeto.',
      ),
    );

    await expect(
      service.update(projectId, { modelId: null }, user),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(project.save).not.toHaveBeenCalled();
  });
});
