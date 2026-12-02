import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateProjectAiConfigDto } from './ai-config.dto';

describe('UpdateProjectAiConfigDto', () => {
  it('remove espaços do modelId e mantém null válido', async () => {
    const dto = plainToInstance(UpdateProjectAiConfigDto, {
      modelId: '  mdl_84f2  ',
    });

    expect(dto.modelId).toBe('mdl_84f2');
    expect(await validate(dto)).toEqual([]);

    const cleared = plainToInstance(UpdateProjectAiConfigDto, {
      modelId: null,
    });
    expect(await validate(cleared)).toEqual([]);
  });

  it('rejeita modelId contendo apenas espaços', async () => {
    const dto = plainToInstance(UpdateProjectAiConfigDto, {
      modelId: '   ',
    });
    const errors = await validate(dto);

    expect(errors.map(({ property }) => property)).toContain('modelId');
    expect(
      errors.find(({ property }) => property === 'modelId')?.constraints,
    ).toHaveProperty('isNotEmpty');
  });
});
