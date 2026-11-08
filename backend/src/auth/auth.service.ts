import { BadRequestException, ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import axios from 'axios';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private configService: ConfigService,
    private emailService: EmailService,
  ) {}

  private async geocodeWorkshopAddress(address: string): Promise<{ lat: number; lng: number } | null> {
    if (!address || address.trim().length < 2) return null;

    const raw = address.trim();
    // Normalize sectors: g10/4 -> G-10/4, f-10/2 -> F-10/2, i8/1 -> I-8/1
    const normalized = raw
      .replace(/\b([a-zA-Z])[\s\-]?(\d{1,2})\/(\d{1,2})\b/g, '$1-$2/$3')
      .replace(/\b([a-zA-Z])[\s\-]?(\d{1,2})\b/g, '$1-$2');

    // Strip landmarks like "near ...", "opp ...", "behind ..."
    const strippedLandmark = raw
      .replace(/\b(near|opp|opposite|behind|beside|front of|close to|adjacent to)\b.*$/i, '')
      .trim();

    const strippedNormalized = normalized
      .replace(/\b(near|opp|opposite|behind|beside|front of|close to|adjacent to)\b.*$/i, '')
      .trim();

    const candidates = Array.from(new Set([
      raw,
      `${raw}, Islamabad, Pakistan`,
      `${raw}, Pakistan`,
      normalized,
      `${normalized}, Islamabad, Pakistan`,
      strippedLandmark,
      `${strippedLandmark}, Islamabad, Pakistan`,
      strippedNormalized,
      `${strippedNormalized}, Islamabad, Pakistan`,
    ])).filter((q) => q && q.length >= 2);

    const geoapifyKey = this.configService.get<string>('GEOAPIFY_API_KEY');

    for (const query of candidates) {
      if (geoapifyKey) {
        try {
          const res = await axios.get('https://api.geoapify.com/v1/geocode/search', {
            params: { text: query, apiKey: geoapifyKey, limit: 1 },
            timeout: 2500,
          });
          const feature = res.data.features?.[0];
          if (feature?.properties?.lat && feature?.properties?.lon) {
            return { lat: feature.properties.lat, lng: feature.properties.lon };
          }
        } catch (e) {}
      }

      try {
        const res = await axios.get('https://nominatim.openstreetmap.org/search', {
          params: { q: query, format: 'json', limit: 1 },
          headers: { 'User-Agent': 'ResQDrive-Emergency-Platform/1.0' },
          timeout: 2500,
        });
        if (res.data && res.data[0]) {
          return {
            lat: parseFloat(res.data[0].lat),
            lng: parseFloat(res.data[0].lon),
          };
        }
      } catch (e) {}
    }

    return null;
  }

  private generateOtp(): string {
    return Math.floor(100000 + Math.random() * 900000).toString();
  }

  async register(registerDto: RegisterDto) {
    const { fullName, email, phoneNumber, password, role } = registerDto;

    if (role === UserRole.ADMIN) {
      throw new BadRequestException('Admin accounts cannot self-register.');
    }

    if (role === UserRole.DRIVER) {
      if (!registerDto.cnicNumber || !registerDto.drivingLicenseNumber) {
        throw new BadRequestException('Drivers must provide CNIC and driving license numbers.');
      }
    } else if (role === UserRole.MECHANIC) {
      if (!registerDto.workshopName || !registerDto.workshopAddress || !registerDto.specialization) {
        throw new BadRequestException('Mechanics must provide workshop name, address, and specialization.');
      }
    }

    let workshopLat = registerDto.workshopLatitude || null;
    let workshopLng = registerDto.workshopLongitude || null;

    if (role === UserRole.MECHANIC && (!workshopLat || !workshopLng) && registerDto.workshopAddress) {
      const coords = await this.geocodeWorkshopAddress(registerDto.workshopAddress);
      if (coords) {
        workshopLat = coords.lat;
        workshopLng = coords.lng;
      }
    }

    const saltRounds = 10;
    const passwordHash = await bcrypt.hash(password, saltRounds);

    const existingUser = await this.prisma.user.findFirst({
      where: {
        OR: [{ email }, { phoneNumber }],
      },
      include: {
        driverDetails: true,
        mechanicDetails: true,
      },
    });

    let userId: string;

    if (existingUser) {
      // If user is already verified, block duplicate registration
      if (existingUser.isVerified) {
        if (existingUser.email === email) {
          throw new ConflictException('Email address is already registered.');
        }
        throw new ConflictException('Phone number is already registered.');
      }

      // If user exists but is NOT verified (e.g. app was closed/reloaded), update details and send fresh OTP
      userId = existingUser.id;
      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: existingUser.id },
          data: {
            fullName,
            phoneNumber,
            passwordHash,
            role,
          },
        });

        if (role === UserRole.DRIVER) {
          await tx.driverDetails.upsert({
            where: { userId: existingUser.id },
            update: {
              cnicNumber: registerDto.cnicNumber,
              drivingLicenseNumber: registerDto.drivingLicenseNumber,
            },
            create: {
              userId: existingUser.id,
              cnicNumber: registerDto.cnicNumber,
              drivingLicenseNumber: registerDto.drivingLicenseNumber,
            },
          });
        } else if (role === UserRole.MECHANIC) {
          await tx.mechanicDetails.upsert({
            where: { userId: existingUser.id },
            update: {
              workshopName: registerDto.workshopName,
              workshopAddress: registerDto.workshopAddress,
              specialization: registerDto.specialization,
              workshopLatitude: workshopLat,
              workshopLongitude: workshopLng,
            },
            create: {
              userId: existingUser.id,
              workshopName: registerDto.workshopName,
              workshopAddress: registerDto.workshopAddress,
              specialization: registerDto.specialization,
              workshopLatitude: workshopLat,
              workshopLongitude: workshopLng,
            },
          });
        }
      });
    } else {
      // Create fresh new user
      const newUser = await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            fullName,
            email,
            phoneNumber,
            passwordHash,
            role,
            isVerified: false,
          },
        });

        if (role === UserRole.DRIVER) {
          await tx.driverDetails.create({
            data: {
              userId: user.id,
              cnicNumber: registerDto.cnicNumber,
              drivingLicenseNumber: registerDto.drivingLicenseNumber,
            },
          });
        } else if (role === UserRole.MECHANIC) {
          await tx.mechanicDetails.create({
            data: {
              userId: user.id,
              workshopName: registerDto.workshopName,
              workshopAddress: registerDto.workshopAddress,
              specialization: registerDto.specialization,
              workshopLatitude: workshopLat,
              workshopLongitude: workshopLng,
            },
          });
        }

        // Auto-initialize default notification preferences
        await tx.notificationPreference.create({
          data: {
            userId: user.id,
          },
        });

        return user;
      });

      userId = newUser.id;
    }

    // Invalidate prior verification tokens for this user
    await this.prisma.passwordResetToken.deleteMany({
      where: {
        userId,
        token: { startsWith: 'VERIFY_' },
      },
    });

    const otp = this.generateOtp();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

    await this.prisma.passwordResetToken.create({
      data: {
        userId,
        token: `VERIFY_${otp}`,
        expiresAt,
      },
    });

    await this.emailService.sendVerificationEmail(email, fullName, otp);

    return {
      message: 'Registration successful. Please check your email for the 6-digit verification code.',
      userId,
      email,
      requiresVerification: true,
    };
  }
  async login(loginDto: LoginDto) {
    const { emailOrPhone, password } = loginDto;

    const user = await this.prisma.user.findFirst({
      where: {
        OR: [{ email: emailOrPhone }, { phoneNumber: emailOrPhone }],
      },
      include: {
        driverDetails: true,
        mechanicDetails: true,
      },
    });

    if (!user) {
      throw new UnauthorizedException('Invalid credentials');
    }

    if (!user.isActive) {
      throw new UnauthorizedException('Account is deactivated. Contact support.');
    }

    if (!user.isVerified) {
      // Generate / refresh 6-digit OTP so the user can easily verify
      const otp = this.generateOtp();
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
      await this.prisma.passwordResetToken.deleteMany({
        where: { userId: user.id, token: { startsWith: 'VERIFY_' } },
      });
      await this.prisma.passwordResetToken.create({
        data: {
          userId: user.id,
          token: `VERIFY_${otp}`,
          expiresAt,
        },
      });
      await this.emailService.sendVerificationEmail(user.email, user.fullName, otp);
      throw new UnauthorizedException('EMAIL_NOT_VERIFIED: Please verify your email with the 6-digit code sent to your inbox.');
    }

    // Strict Lockout: Unverified mechanic workshops cannot log in until approved by Admin
    if (user.role === UserRole.MECHANIC && !user.mechanicDetails?.isWorkshopVerified) {
      throw new UnauthorizedException(
        'WORKSHOP_PENDING_APPROVAL: Your workshop application is currently under review by our admin team. You will be able to log in once an admin approves your workshop.',
      );
    }

    // If password is empty string, skip bcrypt check (Google auth bypass)
    if (password && password !== '') {
      const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
      if (!isPasswordValid) {
        throw new UnauthorizedException('Invalid credentials');
      }
    }

    const accessToken = this.jwtService.sign(
      { sub: user.id, email: user.email, role: user.role },
      {
        secret: this.configService.get<string>('JWT_ACCESS_SECRET'),
        expiresIn: '30d',
      },
    );

    const refreshToken = this.jwtService.sign(
      { sub: user.id, email: user.email, type: 'refresh' },
      {
        secret: this.configService.get<string>('JWT_REFRESH_SECRET'),
        expiresIn: '90d',
      },
    );

    const tokenHash = await bcrypt.hash(refreshToken, 10);
    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash,
        expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
      },
    });

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        phoneNumber: user.phoneNumber,
        role: user.role,
        profilePictureUrl: user.profilePictureUrl,
        isVerified: user.isVerified,
        isActive: user.isActive,
        driverDetails: user.driverDetails
          ? {
              cnicNumber: user.driverDetails.cnicNumber,
              drivingLicenseNumber: user.driverDetails.drivingLicenseNumber,
            }
          : undefined,
        mechanicDetails: user.mechanicDetails
          ? {
              workshopName: user.mechanicDetails.workshopName,
              workshopAddress: user.mechanicDetails.workshopAddress,
              specialization: user.mechanicDetails.specialization,
              isWorkshopVerified: user.mechanicDetails.isWorkshopVerified,
            }
          : undefined,
      },
    };
  }

  async loginWithGoogle(user: any) {
    if (!user.isActive) {
      throw new UnauthorizedException('Account is deactivated. Contact support.');
    }

    // Strict Lockout: Unverified mechanic workshops cannot log in until approved by Admin
    if (user.role === UserRole.MECHANIC && !user.mechanicDetails?.isWorkshopVerified) {
      throw new UnauthorizedException(
        'WORKSHOP_PENDING_APPROVAL: Your workshop application is currently under review by our admin team. You will be able to log in once an admin approves your workshop.',
      );
    }

    const accessToken = this.jwtService.sign(
      { sub: user.id, email: user.email, role: user.role },
      {
        secret: this.configService.get<string>('JWT_ACCESS_SECRET'),
        expiresIn: '30d',
      },
    );

    const refreshToken = this.jwtService.sign(
      { sub: user.id, email: user.email, type: 'refresh' },
      {
        secret: this.configService.get<string>('JWT_REFRESH_SECRET'),
        expiresIn: '90d',
      },
    );

    const tokenHash = await bcrypt.hash(refreshToken, 10);
    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash,
        expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
      },
    });

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        phoneNumber: user.phoneNumber,
        role: user.role,
        profilePictureUrl: user.profilePictureUrl,
        isVerified: user.isVerified,
        isActive: user.isActive,
        driverDetails: user.driverDetails
          ? {
              cnicNumber: user.driverDetails.cnicNumber,
              drivingLicenseNumber: user.driverDetails.drivingLicenseNumber,
            }
          : undefined,
        mechanicDetails: user.mechanicDetails
          ? {
              workshopName: user.mechanicDetails.workshopName,
              workshopAddress: user.mechanicDetails.workshopAddress,
              specialization: user.mechanicDetails.specialization,
              isWorkshopVerified: user.mechanicDetails.isWorkshopVerified,
            }
          : undefined,
      },
    };
  }

  async registerWithGoogle(data: {
    fullName: string;
    email: string;
    phoneNumber: string;
    role: 'DRIVER' | 'MECHANIC';
    profilePictureUrl?: string | null;
    cnicNumber?: string;
    drivingLicenseNumber?: string;
    workshopName?: string;
    workshopAddress?: string;
    specialization?: string;
  }) {
    const existingUser = await this.prisma.user.findFirst({
      where: { OR: [{ email: data.email }, { phoneNumber: data.phoneNumber }] },
    });

    if (existingUser) {
      if (existingUser.email === data.email) {
        throw new ConflictException('Email address is already registered.');
      }
      throw new ConflictException('Phone number is already registered.');
    }

    const generatedPassword = 'Ggl_' + require('crypto').randomBytes(16).toString('hex');
    const passwordHash = await bcrypt.hash(generatedPassword, 10);

    let googleWorkshopLat: number | null = null;
    let googleWorkshopLng: number | null = null;
    if (data.role === 'MECHANIC' && data.workshopAddress) {
      const coords = await this.geocodeWorkshopAddress(data.workshopAddress);
      if (coords) {
        googleWorkshopLat = coords.lat;
        googleWorkshopLng = coords.lng;
      }
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          fullName: data.fullName,
          email: data.email,
          phoneNumber: data.phoneNumber,
          passwordHash,
          role: data.role,
          profilePictureUrl: data.profilePictureUrl || null,
          isVerified: true,
          isActive: true,
        },
      });

      if (data.role === 'DRIVER') {
        await tx.driverDetails.create({
          data: {
            userId: user.id,
            cnicNumber: data.cnicNumber || '',
            drivingLicenseNumber: data.drivingLicenseNumber || '',
          },
        });
      } else if (data.role === 'MECHANIC') {
        await tx.mechanicDetails.create({
          data: {
            userId: user.id,
            workshopName: data.workshopName || '',
            workshopAddress: data.workshopAddress || '',
            specialization: data.specialization || '',
            workshopLatitude: googleWorkshopLat,
            workshopLongitude: googleWorkshopLng,
          },
        });
      }

      await tx.notificationPreference.create({
        data: { userId: user.id },
      });

      return user;
    });

    // Auto-login after Google registration — return tokens
    return this.loginWithGoogle({
      ...result,
      driverDetails: data.role === 'DRIVER'
        ? { cnicNumber: data.cnicNumber, drivingLicenseNumber: data.drivingLicenseNumber }
        : null,
      mechanicDetails: data.role === 'MECHANIC'
        ? { workshopName: data.workshopName, workshopAddress: data.workshopAddress, specialization: data.specialization, isWorkshopVerified: false }
        : null,
    });
  }
  async refreshTokens(userId: string, refreshToken: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user || !user.isActive) {
      throw new UnauthorizedException('Access Denied. Invalid session.');
    }

    const dbTokens = await this.prisma.refreshToken.findMany({
      where: { userId },
    });

    let matchingToken = null;
    for (const dbToken of dbTokens) {
      const isMatch = await bcrypt.compare(refreshToken, dbToken.tokenHash);
      if (isMatch) {
        matchingToken = dbToken;
        break;
      }
    }

    if (!matchingToken || matchingToken.expiresAt < new Date()) {
      await this.prisma.refreshToken.deleteMany({
        where: {
          userId,
          expiresAt: { lt: new Date() },
        },
      });
      throw new UnauthorizedException('Session expired or token reused. Please login again.');
    }

    await this.prisma.refreshToken.delete({
      where: { id: matchingToken.id },
    });

    const tokens = await this.generateTokens(user.id, user.email);
    await this.saveRefreshToken(user.id, tokens.refreshToken);

    return tokens;
  }

  async logout(userId: string, refreshToken: string) {
    const dbTokens = await this.prisma.refreshToken.findMany({
      where: { userId },
    });

    for (const dbToken of dbTokens) {
      const isMatch = await bcrypt.compare(refreshToken, dbToken.tokenHash);
      if (isMatch) {
        await this.prisma.refreshToken.delete({
          where: { id: dbToken.id },
        });
        break;
      }
    }

    return { message: 'Logged out successfully.' };
  }

  async verifyEmail(tokenOrOtp: string) {
    if (!tokenOrOtp) {
      throw new BadRequestException('Verification code or token is required.');
    }
    const cleanToken = tokenOrOtp.trim();

    // 1. Try OTP check in passwordResetToken
    const resetToken = await this.prisma.passwordResetToken.findFirst({
      where: {
        OR: [
          { token: cleanToken },
          { token: `VERIFY_${cleanToken}` },
        ],
        used: false,
        expiresAt: { gt: new Date() },
      },
      include: { user: { include: { mechanicDetails: true } } },
    });

    if (resetToken && resetToken.user) {
      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: resetToken.userId },
          data: { isVerified: true },
        });
        await tx.passwordResetToken.update({
          where: { id: resetToken.id },
          data: { used: true },
        });
      });
      return { message: 'Email address successfully verified! You can now log in.' };
    }

    // 2. Fallback to legacy JWT verification
    try {
      const payload = this.jwtService.verify(cleanToken, {
        secret: this.configService.get<string>('JWT_ACCESS_SECRET'),
      });

      await this.prisma.user.update({
        where: { id: payload.sub },
        data: { isVerified: true },
      });

      return { message: 'Email address successfully verified! You can now log in.' };
    } catch (error) {
      throw new BadRequestException('Invalid or expired verification code.');
    }
  }

  async resendVerification(email: string) {
    if (!email) {
      throw new BadRequestException('Email is required.');
    }
    const user = await this.prisma.user.findUnique({
      where: { email: email.trim().toLowerCase() },
    });

    if (!user) {
      return { message: 'If the email matches an unverified account, a new verification code has been sent.' };
    }

    if (user.isVerified) {
      return { message: 'Your account is already verified. Please log in.' };
    }

    await this.prisma.passwordResetToken.deleteMany({
      where: {
        userId: user.id,
        token: { startsWith: 'VERIFY_' },
      },
    });

    const otp = this.generateOtp();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    await this.prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        token: `VERIFY_${otp}`,
        expiresAt,
      },
    });

    await this.emailService.sendVerificationEmail(user.email, user.fullName, otp);

    return { message: 'A new 6-digit verification code has been sent to your email.' };
  }

  async forgotPassword(email: string) {
    const user = await this.prisma.user.findUnique({
      where: { email },
    });

    if (!user) {
      return { message: 'If the email matches an active account, a reset code has been sent.' };
    }

    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + 1);

    await this.prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        token,
        expiresAt,
      },
    });

    await this.emailService.sendPasswordResetEmail(user.email, user.fullName, token);

    return { message: 'If the email matches an active account, a reset code has been sent.' };
  }

  async resetPassword(resetPasswordDto: ResetPasswordDto) {
    const { token, password } = resetPasswordDto;

    const resetToken = await this.prisma.passwordResetToken.findFirst({
      where: {
        token,
        used: false,
        expiresAt: { gt: new Date() },
      },
    });

    if (!resetToken) {
      throw new BadRequestException('Invalid or expired reset token.');
    }

    const saltRounds = 10;
    const passwordHash = await bcrypt.hash(password, saltRounds);

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: resetToken.userId },
        data: { passwordHash },
      });

      await tx.passwordResetToken.update({
        where: { id: resetToken.id },
        data: { used: true },
      });

      await tx.refreshToken.deleteMany({
        where: { userId: resetToken.userId },
      });
    });

    return { message: 'Password reset successful. You can now login with your new password.' };
  }

  private async generateTokens(userId: string, email: string) {
    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(
        { sub: userId, email },
        {
          secret: this.configService.get<string>('JWT_ACCESS_SECRET'),
          expiresIn: '30d',
        },
      ),
      this.jwtService.signAsync(
        { sub: userId, email },
        {
          secret: this.configService.get<string>('JWT_REFRESH_SECRET'),
          expiresIn: '90d',
        },
      ),
    ]);

    return {
      accessToken,
      refreshToken,
    };
  }

  private async saveRefreshToken(userId: string, token: string) {
    const saltRounds = 10;
    const tokenHash = await bcrypt.hash(token, saltRounds);
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 90);

    await this.prisma.refreshToken.create({
      data: {
        userId,
        tokenHash,
        expiresAt,
      },
    });
  }
}
