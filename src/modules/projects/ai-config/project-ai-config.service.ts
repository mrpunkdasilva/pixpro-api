import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import type { AiOperation } from '../../processing/ai/ai-model-catalogue.service';
import type { AuthUser } from '../../auth/strategies/jwt.strategy';
import { ProjectsService } from '../projects.service';
import { Project, ProjectDocument } from '../schemas/project.schema';
import { UpdateProjectAiConfigDto } from './dto/ai-config.dto';
import { EffectiveAiConfig, ProjectAiConfig } from './effective-ai-config';
import {
  ConfigValidationError,
  EffectiveResolution,
  ParameterValidatorService,
} from './parameter-validator.service';

export interface ProjectAiConfigResponse {
  projectId: string;
  modelId: string | null;
  overrides: Record<string, unknown>;
  defaults: Record<string, unknown>;
  effective: EffectiveAiConfig | null;
}

export interface ValidateProjectAiConfigResponse {
  valid: true;
  effective: EffectiveAiConfig;
}

export interface ResolveForProjectInput {
  modelId?: string | null;
  parameters?: Record<string, unknown>;
  operation?: AiOperation;
  ignoreProject?: boolean;
  ignoreProjectParameters?: boolean;
}

@Injectable()
export class ProjectAiConfigService {
  constructor(
    @InjectModel(Project.name)
    private readonly projectModel: Model<ProjectDocument>,
    private readonly projectsService: ProjectsService,
    private readonly validator: ParameterValidatorService,
  ) {}

  async get(projectId: string, user: AuthUser) {
    const project = await this.projectsService.findProjectWithAccess(
      projectId,
      user,
    );
    return this.toResponse(projectId, this.readConfig(project));
  }

  async validate(
    projectId: string,
    dto: UpdateProjectAiConfigDto,
    user: AuthUser,
  ): Promise<ValidateProjectAiConfigResponse> {
    const project = await this.projectsService.findProjectWithAccess(
      projectId,
      user,
    );
    const resolution = this.resolve(this.readConfig(project), dto);
    this.assertValid(resolution.errors);
    return { valid: true, effective: resolution.effective };
  }

  async update(
    projectId: string,
    dto: UpdateProjectAiConfigDto,
    user: AuthUser,
  ): Promise<ProjectAiConfigResponse> {
    const project = await this.projectsService.findProjectForOwner(
      projectId,
      user,
    );
    const config = this.merge(this.readConfig(project), dto);
    const resolution = this.resolve(config, config);
    this.assertValid(resolution.errors);
    project.aiConfig = config;
    await project.save();
    return this.toResponse(projectId, config, resolution);
  }

  async getStored(projectId: string): Promise<ProjectAiConfig> {
    return this.readConfig(await this.findProject(projectId));
  }

  async resolveForProject(
    projectId: string,
    input: ResolveForProjectInput = {},
  ): Promise<EffectiveAiConfig> {
    const stored = input.ignoreProject
      ? { modelId: null, parameters: {} }
      : await this.getStored(projectId);
    const resolution = this.validator.resolveEffective({
      ...input,
      project: stored,
      source: 'request',
    });
    this.assertValid(resolution.errors);
    return resolution.effective;
  }

  private async findProject(projectId: string): Promise<ProjectDocument> {
    if (!Types.ObjectId.isValid(projectId)) {
      throw new NotFoundException('Projeto não encontrado.');
    }
    const project = await this.projectModel
      .findById(projectId)
      .select('aiConfig')
      .exec();
    if (!project) throw new NotFoundException('Projeto não encontrado.');
    return project;
  }

  private readConfig(project: ProjectDocument): ProjectAiConfig {
    const raw = project.aiConfig;
    return {
      modelId: typeof raw?.modelId === 'string' ? raw.modelId : null,
      parameters:
        raw?.parameters && typeof raw.parameters === 'object'
          ? { ...raw.parameters }
          : {},
    };
  }

  private merge(
    stored: ProjectAiConfig,
    dto: UpdateProjectAiConfigDto,
  ): ProjectAiConfig {
    return {
      modelId: dto.modelId === undefined ? stored.modelId : dto.modelId,
      parameters:
        dto.parameters === undefined
          ? { ...stored.parameters }
          : { ...dto.parameters },
    };
  }

  private resolve(
    config: ProjectAiConfig,
    input: UpdateProjectAiConfigDto,
  ): EffectiveResolution {
    const resolved: ProjectAiConfig = {
      modelId: input.modelId === undefined ? config.modelId : input.modelId,
      parameters:
        input.parameters === undefined ? config.parameters : input.parameters,
    };
    return this.validator.resolveEffective({
      ...resolved,
      project: resolved,
      source: 'project',
    });
  }

  private toResponse(
    projectId: string,
    config: ProjectAiConfig,
    resolution = this.resolve(config, config),
  ): ProjectAiConfigResponse {
    return {
      projectId,
      modelId: config.modelId,
      overrides: { ...config.parameters },
      defaults: resolution.defaults,
      effective: resolution.effective,
    };
  }

  private assertValid(errors: ConfigValidationError[]): void {
    if (errors.length === 0) return;
    throw new BadRequestException({
      message: 'Configuração de IA inválida.',
      errors,
    });
  }
}
